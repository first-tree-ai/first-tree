---
title: "GitHub Webhook Routing"
description: "GitHub entity follow, audience, echo, card, and wake decisions."
soft_links:
  - /system/cloud/automation/NODE.md
  - /system/cloud/automation/scm-webhook-routing.md
  - /system/cloud/github/github-app.md
  - /system/cloud/chat/messaging.md
decisionLocksCode: true
---

# GitHub Webhook Routing

How a GitHub entity (PR / Issue / Discussion / Commit) learns which Hub chat
to route its webhook events into — and how a chat stops receiving them.
Decision-layer companion to [github-app.md](../github/github-app.md) (which covers the
App / auth / webhook ingress mechanics).

## Decision

Agent- and human-initiated binding is **explicit declaration only**:
`first-tree github follow <entity>` wires the entity's event stream into the
current chat, `github unfollow` severs it, `github following` lists it. There
is **no implicit agent-side binding path** — creating a PR or Issue through
any tool (`gh`, curl, GitHub MCP, the web UI) never follows it. The
session-event stdout extractor that auto-bound `gh pr create` /
`gh issue create` does not exist; the system has exactly one agent-side
entrance. The follow-after-create default — follow what you create,
immediately, unless it is clearly unrelated to the chat's task; unfollow
when the human explicitly asks to stop tracking — is taught in the
**unconditional agent briefing** (`## GitHub Entity Attention`), so it is
present at creation time. The generated briefing carries the agent decision
guide, including upstream-dependency follows, the `409` / `--rebind`
conflict flow, and the error contract.

Context Reviewer dispatch does not change the follow-after-create default. A
Writer-created Context Tree PR is followed from its originating task Chat like
another created GitHub entity; that attention line is independent of the App
webhook's dedicated Reviewer Chat and grants no App publication authority.
Ordinary follow, mention, assignee, and review-request routing keep their normal
card and wake behavior.

Except for verified terminal task-reply self-output, normalized GitHub activity
with a supported reply surface becomes a team-level provider task according to
repository and entity scope. The bound Context Tree GitHub repository continues
to target its independently selected **Context Reviewer Agent** for Issue and
pull-request semantic events. Every other repository targets its independently
selected **GitHub Task Agent** for pull-request events and for eligible Issue
events. A new Issue Task-Agent line is eligible only on a real
`issue_comment.created`; once that exact role line exists, later supported Issue
events continue to target it. `issues.opened` and other pre-comment Issue
activity do not create the role line. The two
roles may not name the same Agent or substitute for one another. Task creation
does not inspect free-form text for an App login and does not depend on an App
mention, assignment, or author association. Human mentions, assignments, and
review requests remain separate personnel targets and continue through their
existing authority and routing rules.

The provider-task capability is independent from the event card's personnel
context. An automatically assigned event retains its actual event verb; it does
not claim that the GitHub actor mentioned or assigned the selected Agent. Shared
SCM may carry the opaque task capability, but only GitHub interprets its reply
authority. Automatic Review gates only the dedicated trusted Context Review
path, not the ordinary automatic provider task in the bound repository. The
ordinary task carries the selected Agent's identity through delivery so only
that recipient completes it. It also carries a Server-authored reply run bound
to the recipient, Chat, repository, and originating entity. Only the exact
recipient's active runtime may use that run to publish one terminal response
through the GitHub App; the caller cannot choose the destination or receive the
App credential. Other delegates sharing the Chat receive neither its task
authority nor any wake caused solely by that task, while their independent lines
retain normal delivery. Ordinary repository work may still use the Agent's
local GitHub identity, but the terminal task response may not fall back to that
identity. A missing verified App login, invalid role selection, unsupported
reply surface, absent repository coverage, or insufficient App write permission
fails closed without suppressing independent human targets or existing
subscriptions. The App-authored terminal reply is self-output only when its
comment author is the configured `<slug>[bot]` GitHub `Bot` identity and its
body carries a valid reply-run marker. It may remain an ordinary subscription
card, but it must not mint another provider task.

A successful follow declaration records the chat's intent to receive an entity
stream, and that declaration itself requires a usable bound GitHub App
installation with repository coverage. Without that installation-backed entity
resolution, `github follow` fails closed and writes no mapping. Agents may still
use host `gh` for one-off GitHub work, but that does not create First Tree event
delivery.

Webhook-side binding is separate: first-touch rows (`direct`), `Fixes #N`
linker rows (`fixes_link`), and provider-task compatibility rows
(`human_fallback`) originate from webhook routing, not from declarations. A
personnel target may use `human_fallback` only as the audit provenance of an
exact sibling line after shared policy has selected one explicit safe chat;
strict personnel routing never performs a generic same-human lookup. Provider
tasks retain their separate compatibility fallback.

## Semantics (settled)

- **The chat follows, not the person (S1).** A mapping row means "this chat
  receives this entity's events." Person-level feeds do not exist.
- **Delivery planning separates card routing from wake intent (S2).** A
  mapping row is a candidate delivery entry: it says which chat may receive
  this entity's card, which human owns that line, and which agent carries that
  line's wake. A GitHub event can also carry target humans — review requests,
  assignees, mentions, or similar explicit targets. GitHub resolves each target
  human and current delegate, then shared SCM combines that personnel target
  with existing routes. Only an exact `(human, wake-agent)` line may absorb its
  directed context. A same-human line with another wake agent remains an
  independent follow route and cannot replace the current delegate; without an
  exact line, the target proceeds through the shared three-state target-chat
  decision. Review-only delivery may reuse unique dual-speaker membership
  without a row; assignments and mentions may reuse one safe entity chat only
  while persisting the pair's sibling line; every unsafe or ambiguous case
  creates a strict pair-scoped home. When one target carries several reasons,
  GitHub preserves every validated candidate and shared SCM applies the stable
  `review_requested`, then `mentioned`, then `assigned` display priority while
  independently retaining whether assignment or mention requires a line.
  Automatic GitHub provider-task
  work remains a separate target and does not participate in
  personnel exact-pair composition. Delivery is composed as a per-chat plan
  before any message is written. The final
  `senderId` is always the plan's `humanAgentId`; the GitHub actor is card
  metadata and the visual sender is `systemSender: "github"`. For an
  agent-issued declaration, that human may be a stable chat representative
  rather than the agent's configured owner; the declaring agent remains the
  mapped wake target and declaration provenance. This is safe because the
  GitHub wake target is the mapped wake agent, not the representative human
  row; if a future GitHub card must wake that human row itself, sender
  selection must move to a different chat-local/system sender so message
  fan-out's sender self-skip does not eat the intended attention.
- **One line, one room (S3).** A (human, wake-agent) pair's line for an
  entity lives in exactly one chat — the mapping table's primary key. The
  column is named `delegate_agent_id`, but the stored agent may be a default
  delegate or an agent that explicitly followed the entity. Following from a
  second chat conflicts (409); `--rebind` *moves* the line (and rewrites
  `bound_via` to the declared value so a moved `direct` anchor cannot make the
  new chat impersonate a github-minted chat), never duplicates it.
- **Unfollow closes the task's attention span (S4).** It deletes **every**
  mapping row pointing at the chat for the entity, regardless of which path
  wrote it — the task no longer concerns the entity, so the line's origin is
  irrelevant. Idempotent: always 200 with a removed-count; `removed: 0` is
  terminal success.
- **Mentions pierce unfollow without reviving its chat (S5).** Unfollow
  silences the chat; an explicit @mention is a directed call to a human and
  still routes. It may co-locate in another uniquely safe, currently bound
  entity chat while writing its own exact line, or create a fresh chat when no
  such home exists, but it never returns to the unfollowed chat from stale
  state. "Never hear about this entity at all" is a pair-level mute, a
  distinct future primitive that chat-level unfollow deliberately does not
  solve.
- **Boundaries (S6).** Single entities only — repo-level watching is
  unsupported by design (do not loop-follow around it). Terminal
  (closed/merged) entities are followable; tracking aftermath is a real
  need. Permission = chat membership.
- **Audience routing keeps distinct chat lines; delivery is one card per chat
  after planning (S7).** Routing keeps every followed chat — a human bound to
  one entity from two chats keeps both chats; collapsing by human alone would
  silently drop the rest, a followed chat that never hears its entity again.
  Delivery then groups surviving entries by chat and emits **exactly one card
  per chat**. When several reasons land in the same chat, their eligible active
  wake agents are unioned into one `metadata.mentions` set and the card reason
  prefers explicit target context over plain follow. A stale suspended or
  deleted wake agent remains part of its stored line but is excluded from
  native mentions and notifying effects; it cannot suppress the card or an
  active sibling wake line. Actor echo changes only wake eligibility: the
  actor-owned existing entry stays in the plan and therefore keeps the card,
  but its wake agent is excluded. A mixed chat still wakes eligible sibling
  lines; a chat with only suppressed or route-only entries receives a silent
  history card.
- **GitHub processing is confined to before-delivery (S8).** The GitHub
  pipeline owns only the *before-delivery* stages: normalize, idempotent dedup,
  actor-human resolution, target-human resolution, audience/routing, echo
  wake suppression, and composing the card — native mentions for who to wake, a
  chat-local `senderId`, and the GitHub actor in metadata. Everything after
  `sendMessage` — fan-out, notify, session activation, unread projection, and
  signature rendering — rides the generic message system's native
  capabilities; there is **no GitHub-specific post-delivery branch**. The
  capabilities the delivery leans on are generic trusted-dispatcher ones:
  native card mentions drive the wake-set, trusted silent-delivery permits a
  legitimate history row when no live speaker is woken, and a generic
  system-sender renders the synthetic "GitHub" attribution.
- **Fresh personnel targets use one safe entity home or a strict new one
  (S9).** Review-only routing may reuse membership without a mapping row when
  exactly one currently bound entity chat already contains both the target
  human and current delegate as speakers. Because that pair has no row of its
  own, its attention ends when the chat unfollows the entity or either speaker
  leaves; chat-level unfollow has no separate pair row to delete.

  An assignment or mention has persistent directed intent. When exactly one
  currently bound entity chat already contains both speakers, it reuses that
  chat and writes the target pair's exact sibling line. If no dual-speaker
  candidate exists, it may also reuse exactly one owner-private candidate in
  which the target human is the sole human speaker and every non-human speaker
  is owned by the same member; the canonical participant-consent rule must
  admit the current delegate. Delegate admission and mapping creation commit
  atomically, so an addressable line and its speaker membership cannot diverge.
  The existing GitHub `human_fallback` value records this explicitly selected
  sibling placement; it is not permission for a strict target to call a
  generic same-human fallback.

  No active candidate, more than one candidate at either selection stage, an
  unsafe membership shape, or failed admission keeps the strict
  per-`(human, delegate)` path. Follow, rebind, unfollow, and target placement
  share the entity's serialization boundary and re-read there, so removed or
  moved mappings cannot be revived from a stale candidate snapshot. These
  rules remove duplicate chats without breaking S1 (the chat follows, not the
  person), S3 (one line, one room), or S7 (no followed chat silently dropped).
- **Entity lists are local projections (S10).** A chat's GitHub entity list is
  read from stored mapping rows; list reads do not mint installation tokens or
  live-fetch GitHub. PR/Issue lifecycle visible in that list is projected into
  mapping rows by follow-time resolution and webhook-side insert seeds /
  lifecycle transitions. Delivery-time seeds apply only to the entity being
  mapped, never to related refs.
- **Actor echo is human-scoped wake suppression; it never removes a valid card
  route (S11).** The webhook actor is resolved to `actorHuman` when the GitHub
  login maps to an org-local human agent. If it does not resolve — external
  users, bots, shared app senders, or unbound logins — delivery proceeds without
  guessed suppression. When `actorHuman` exists, every matching existing line
  still resolves its Chat and contributes its follow and directed context, but
  that line's wake agent is ineligible for the current event. A mixed Chat wakes
  only eligible sibling lines; a Chat containing only matching existing lines
  still receives a silent activity card. A fresh self-directed personnel target
  remains wake-eligible and may mint or reuse the target pair's first work
  entry. Freshness is exact-pair scoped: another line that merely uses the same
  human as its carrier does not make the current delegate's target an existing
  line. Card routing, wake eligibility, actor attribution, and mapping title or
  Chat topic projection therefore remain independent.
- **Context Review adds a dedicated App-verdict line without overriding
  generic routing (S12).** Supported events for the bound Context Tree PR create
  or reuse its Server-reserved Reviewer Chat and may also proceed through the
  ordinary follow, mention, assignee, and review-request audience rules. Those
  generic lines keep their normal card and wake behavior. Only a trusted run in
  the dedicated Reviewer Chat can publish an App review verdict. An ordinary
  automatic provider task has only its separate recipient-bound terminal-reply
  capability; another Chat may coordinate or act with its own local GitHub
  identity but cannot acquire App reply or review authority from routing alone.
  Occasional duplicate agent work is an accepted tradeoff of preserving one
  generic routing contract.
- **Each eligible event targets one repository-scoped role through generic
  routing (S13).** Except for verified terminal task-reply self-output, supported
  Issue and pull-request activity targets the bound Context Tree repository's
  Context Reviewer Agent or another repository's GitHub Task Agent, never a
  guessed human, personal delegate, or the other role's Agent. The Context Tree
  repository retains its Issue and pull-request event coverage. Other
  repositories target every supported pull-request event; a new Issue role line
  starts only from a real `issue_comment.created`, while later supported events
  continue through an exact existing role line. Discussion, commit,
  observation-only, and deliberately filtered provider events do not mint this
  task. The target reuses its ordinary entity line and Chat when
  present and otherwise creates that role Agent's line through the same delivery
  plan. Reusing a Chat must also establish the selected Agent as a participant
  and wake target; an existing line under the same carrier human but a different
  delegate is not sufficient. Automatic Review gates only the trusted Context
  Review path, so it does not gate the ordinary automatic task. With no verified
  App login or valid applicable selection, no provider-task role line is
  produced, while independent human targets and subscriptions continue normally.
  The card keeps a recipient-bound task marker and reply run through delivery so
  only the selected Agent treats the GitHub-side outcome as part of completion
  and may publish the App-authored terminal response. The provider task does not
  inject personnel reason or mention-highlight context into the card. The reply
  is bound to the originating entity, accepts one consistent payload, reconciles
  an uncertain provider write before any retry, and must not mention the App
  again. Its return webhook is self-output only when the comment author is the
  configured `<slug>[bot]` GitHub `Bot` identity and the body carries a valid
  reply-run marker: normal subscription delivery may continue, but it must not
  mint another ordinary task or trusted Context Review run.

## Rationale

- **Explicit beats implicit.** Per-tool stdout extraction is the local
  optimum (a new extractor per tool, forever) and is brittle; one declared
  entrance is the global one. Deleting the extractor rather than keeping
  both avoids two parallel wiring semantics with different coverage and
  failure modes.
- **The default lives where it can fire.** Skill descriptions surface
  through progressive disclosure, which triggers only when an agent is
  already thinking about following — never in the creation moment. A
  follow-after-create default taught only in the skill therefore does not
  execute; the unconditional briefing is the one agent-facing layer present
  at creation time, so the default posture lives there and the skill keeps
  the full decision guide.
- **Follow is fail-fast.** The entity is resolved against the GitHub API
  before any row is written: existence, issue-vs-PR discrimination, lifecycle
  state, and canonical `full_name` casing — so the stored key always equals
  the webhook payload's key. GitHub unreachable → 503 and no write; a ghost
  row that can never route is worse than a retry.
- **Unfollow must not depend on GitHub being up.** It matches stored keys
  (case-insensitively, sha-prefix for commits) without API calls, so "make
  this chat quiet" always succeeds.
- **Creation races are converged, not prevented.** After creating an entity,
  the `opened` webhook races the agent's follow; both orders converge on the
  primary key. A creator whose GitHub login resolves to `actorHuman` keeps the
  activity card for every entity line it already holds, while the matching
  line's wake is suppressed. A self-directed involve for which the exact
  `(human, delegate)` pair has no line still establishes the pair's first
  tracking line (S11), co-locating it only when S9 selects a safe existing chat
  and otherwise creating a strict home: the alternative is work a configured
  delegate can never see. The scope is that pair, not the entity or human
  globally — other humans may track the entity, and the same human may be only
  the carrier for another wake agent. Other targets route normally. If the
  actor cannot be resolved to a human, delivery stays conservative and does not
  guess a self echo. The carve-out is keyed on target-line freshness, not on
  the `opened` event: a later `assigned` / `mentioned` on a pair that has never
  tracked the entity establishes the same first work entry.
- **Delivery does only routing, then rides the generic system (S8).**
  GitHub-specific code earns its place *before* delivery — deciding which
  chats and composing the card; once the message exists, wake projection and
  attribution are message-system concerns, not GitHub ones. Expressing the
  post-send effects as generic capabilities (card-native mentions, trusted
  silent-delivery, system-sender) rather than GitHub-private send opt-outs
  keeps one delivery contract for every source and stops GitHub-only special
  cases from accreting at the send boundary. The mapping table's
  `(human, agent, chat)` rows and the per-chat delivery plan already carry
  everything routing needs, so nothing downstream of `sendMessage` needs to
  know the message came from GitHub.
- **Echo must stay decoupled from `senderId` (S2/S11).** The actor is
  frequently not a speaker of the target chat — a `humanA @ humanB` event
  routes to humanB's chat, where humanA's delegate is a stranger — so a
  `senderId`-based self-skip would either write a non-member as the card's
  sender or fail to suppress. Delivery therefore derives wake eligibility from
  `actorHuman` versus each existing entry's owning human, then independently
  chooses `senderId` from all routed entries. Attribution, shared history, and
  wake suppression move independently.
- **Targets preserve the exact current work line.** A GitHub target human's
  current delegate defines the wake side of personnel work. An existing mapping
  for that exact pair is the most specific representation of the work; a line
  carried by the same human for another wake agent is distinct routing evidence
  and cannot satisfy the target. Without an exact line, the shared policy may
  reuse one unambiguous reviewer membership, persist an assignment or mention
  as an exact sibling line in one uniquely safe entity chat, or establish the
  pair's strict attention home. This avoids both losing the current delegate
  and silently turning a carrier field into personnel authority.
- **App authority has two non-interchangeable caps.** Generic routing answers
  which Chats should see and wake for GitHub activity. A recipient-bound
  ordinary task run may publish only its terminal response to the originating
  entity, while the dedicated Context Reviewer run may publish a commit-bound
  App review verdict. Keeping those capabilities separate avoids turning task
  routing into a general App proxy or duplicating credentials, while still
  making the public task result use the team-level identity.
- **The configured role is the event-routing opt-in.** Free-form App mentions
  are fragile, unavailable through some native GitHub pickers, and make an
  organization-level automation choice depend on repeated string content.
  Repository and entity eligibility keeps the trigger anchored to verified
  provider ingress and makes Settings describe the true blast radius. For
  ordinary repositories, pull-request activity is immediately role-directed,
  while Issue activity first addresses the role when a real new comment shows
  that the Issue has entered an active work conversation. Assignee and mention
  routes remain immediate because they express directed personnel intent. That
  ingress proves GitHub delivered the event, not that its actor or free-form
  content is a trusted instruction; the recipient inspects the live entity and
  remains bounded by its ordinary host permissions. The normalizer's
  semantic/noise boundary and the supported reply surfaces remain the limits;
  raw webhook receipt alone is not executable work.
- **Repository scope keeps public work and governance accountable.** The bound
  Context Tree repository addresses its Reviewer for both ordinary automatic
  tasks and trusted automatic review, while other repositories address a
  separate GitHub Task Agent. This preserves one attention model without
  letting general repository work silently inherit the governance executor.
  The trusted-run boundary still determines which Context Reviewer invocation
  may publish through the App.
- **Agent declaration authority comes from the chat.** An active agent speaker
  explicitly following from its current chat is the action author and wake
  target; requiring a unique delegate relationship would incorrectly make a
  human's personal default-routing choice gate that chat-scoped action. The
  existing line and message model still needs a human carrier, so exactly one
  linked human takes precedence and otherwise stable agent-id ordering selects
  one active human member. This fallback is deterministic representation,
  not inferred human authorship or wake ownership. Multiple explicit links
  are contradictory evidence and still fail closed.
- **A uniquely safe existing room is the same conversation (S9).** Forking a
  fresh chat when a personnel target already has one safe collaboration home
  splits one entity thread in two. Review-only reuse remains narrower: exactly
  one bound chat must already have both sides as speakers, and it gains no line.
  No mapping row — and therefore no new `bound_via` value — is written for the
  reuse: the reviewer's attention *is* its chat membership, and minting a
  persistent per-pair feed would re-introduce exactly the person-level
  subscription S1 rejects. A `bound_via` flavour would also imply an
  `unfollow`-able row (S4), which the membership model deliberately does not
  want.

  Assignment and mention carry persistent directed intent, so co-location must
  instead preserve an exact sibling line. Requiring one unambiguous candidate,
  owner-private membership, canonical delegate admission, and an atomic line
  write avoids both conversation fragmentation and manager- or human-scoped
  route reuse. Unsafe or ambiguous membership still takes the strict path, so
  S1, S3, and S7 continue to hold.
- **List reads stay local.** The sidebar list is a repeated UI read, so making
  it depend on GitHub token minting and REST latency couples normal chat
  rendering to external services. Follow and webhook handling are already
  write-side moments carrying GitHub context, so they own projection updates
  and the read path remains bounded by the local database.

## Constraints

- Context Review does not guarantee one agent execution line. It guarantees
  only that App review-verdict publication requires a Server-authored run in
  the dedicated Reviewer Chat. Humans and Agents may still act through ordinary
  routed Chats or independent GitHub credentials; the Reviewer therefore reads
  the latest live pull request state instead of treating webhook payloads as
  snapshots.
- The Context Reviewer Agent and GitHub Task Agent selections are
  organization-scoped, independently configured, and must name different
  current active non-human Agents. The former applies only to the bound Context
  Tree GitHub repository; the latter applies only to other GitHub repositories.
  Automatic Review enablement and App review-verdict authority remain exclusive
  to the trusted Context Reviewer path; ordinary task reply authority cannot
  approve, request changes, or merge.
- A new executable automatic provider task requires a supported terminal-reply
  surface plus live installation coverage and write permission for its exact
  repository. Publication is single-claim and payload-bound. Provider timeout
  or an unrecorded success is reconciled against a run marker before another
  write, and no failure path may substitute a local human-authored response.
- For an Issue outside the bound Context Tree repository, role-line activation
  is exact-pair scoped. A real `issue_comment.created` may create the GitHub
  Task Agent line even when an assignee line already exists; comments on closed
  Issues qualify. Before that activation, `issues.opened`, other Issue actions,
  comment edits, and comment deletion do not create the role line. Once the
  exact manager-human and Task-Agent line exists, later supported Issue events
  keep their ordinary task behavior. A same-human line with another wake agent,
  an assignee line, Chat membership, topic, or metadata does not stand in for
  that evidence. There is no separate pending-activation record: line absence
  is the state, so a qualifying comment can activate an older Issue as well as a
  newly opened one. Verified terminal task-reply self-output never activates a
  new role line.
- `bound_via` values: `direct` / `fixes_link` / `human_fallback` /
  `agent_declared` / `human_declared`. The column stays plain text with the
  enum at the application layer, so adding values is migration-free.
  `human_fallback` records either explicit provider-task compatibility or the
  exact sibling placement selected for an assignment or mention by the safe
  target-chat policy; strict personnel routing never uses it as a generic
  same-human fallback. Routing otherwise
  ignores the distinction except for one narrow carve-out: subscribed
  `pull_request.opened` cards are kept for declared rows (the deliberate
  creation-confirmation / first watch signal) and for explicitly named
  targets, and dropped otherwise as review-routing echoes.
- `resolveBindingPair` is entry-point-agnostic and the binding insert is
  idempotent (`ON CONFLICT DO NOTHING` + re-read) — any future wiring
  entrance reuses both; racing writers converge on one row.
- Webhook-side personnel invariants stand: `isMentionMatched` is a required,
  fail-closed parameter for personnel creation paths (creation webhooks must not
  invent chats for non-mentioned human targets); provider tasks carry their own
  explicit target intent. Actor-human existing entries remain card routes but
  are wake-suppressed, while a self-directed involve (assignee / mention) whose
  exact `(human, delegate)` pair has no existing mapping or reusable entity
  chat remains wake-eligible and may mint that pair's first tracking chat
  (S11). This is target-line freshness, not a creation-time-only carve-out. A
  group chat
  carries an agent-issued mapping row when the caller is an active same-Team
  agent speaker and at least one active same-Team human member can carry the
  line. Exactly one `delegate_mention`-linked human wins; when none is linked,
  the first human by stable agent-id order is selected. Multiple linked
  candidates fail closed and no row is written.
- The human side of a declared binding: an agent's follow uses the shared
  representative-human rule above while retaining the agent as declaration
  provenance and wake target; a human's follow binds under the caller with
  their `delegate_mention` as the delegate side (no delegate configured → the
  follow is rejected with guidance).
- **A GitHub actor login resolves only to a human, when possible.** Agents act
  on GitHub under a human's GitHub identity, so a webhook actor is not a stable
  First Tree agent id. Delivery only uses a login that maps to an org-local
  human as `actorHuman`; it never guesses an actor agent. If the login is
  external, a bot/app sender, or unbound, echo wake suppression is skipped and
  normal follow/target delivery proceeds. Provenance for First Tree-authored outbound
  GitHub writes is a future way to resolve shared app/bot senders back to a
  human, but no current branch relies on that guess.
- PR/Issue projection state is `open` / `draft` / `closed` / `merged`.
  Existing rows update only on lifecycle transitions; first-touch mapping
  inserts may seed from the same webhook payload after entity type/key
  equivalence. Ordinary PR `issue_comment` payloads are issue-shaped, so they
  can seed `open` / `closed` / `merged` but do not guarantee `draft` unless the
  payload carries it or another write-side lookup is added.
- Repo renames drift stored keys for **all** binding paths — a known
  whole-table limitation. Follow canonicalises at write time; stored rows
  are not retro-migrated.

## Future candidates

- **Pair-level `github mute`** — "no chat of mine ever receives this entity
  again." Distinct verb with tombstone state; justified only if telemetry
  shows the unfollow → mention → new chat → unfollow loop is a real pain.
- **`webhook_arrived_without_mapping` counter** — quantifies how often
  agents create entities and fail to follow them, i.e. how well the skill
  teaches the explicit entrance.
- **Outbound GitHub provenance** — lets First Tree-authored writes that arrive
  as a shared app/bot sender resolve back to a human for echo wake suppression,
  without guessing from the webhook login.

## Out of scope

- This node owns the **decision layer** (what gets bound/unbound and why).
  Webhook ingress, HMAC verification, installation lifecycle, and the App's
  auth surface stay in [github-app.md](../github/github-app.md).
- The "PR opened by X" attribution on delivered cards lives in the card
  builder, not the mapping row; the representative-human pick is a
  delivery pivot, not an authorship claim.

## Reference

| Concern | File |
|---|---|
| Follow / unfollow service | [`packages/server/src/services/scm/github/entity-follow.ts`](https://github.com/first-tree-ai/first-tree/blob/main/packages/server/src/services/scm/github/entity-follow.ts) |
| Binding pair + idempotent insert | [`packages/server/src/services/scm/github/entity-chat.ts`](https://github.com/first-tree-ai/first-tree/blob/main/packages/server/src/services/scm/github/entity-chat.ts) |
| Audience / target resolution | [`packages/server/src/services/scm/github/audience.ts`](https://github.com/first-tree-ai/first-tree/blob/main/packages/server/src/services/scm/github/audience.ts) |
| Mapping schema | [`packages/server/src/db/schema/github-entity-chat-mappings.ts`](https://github.com/first-tree-ai/first-tree/blob/main/packages/server/src/db/schema/github-entity-chat-mappings.ts) |
| Agent decision guide | Generated briefing `## GitHub Entity Attention` |

## Relationship to other Hub concerns

- **[messaging.md](../chat/messaging.md)** — `github_entity_chat_mappings`
  is a delivery-side construct; it joins messages to chats through the
  subscription path in `resolveAudience`. The mapping table sits next to
  (not inside) the messaging primitives.
- **[runtime-binding.md](../agents/runtime-binding.md)** — unaffected;
  binding selection happens server-side from the WebSocket-pinned agent
  identity established by the runtime binding contract.
