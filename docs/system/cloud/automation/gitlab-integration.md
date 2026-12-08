---
title: "GitLab Self-Managed Integration"
description: "Inbound GitLab connection, identity and entity routing, Context Reviewer dispatch, and anonymous Context Tree read boundary."
soft_links:
  - /system/cloud/automation/NODE.md
  - /system/cloud/automation/scm-webhook-routing.md
  - /system/cloud/agents/runtime-binding.md
  - /system/cloud/team/tenancy-and-identity.md
  - /system/cloud/web-console.md
  - /system/cloud/chat/inbox-delivery.md
  - /product/foundations/data-trust-boundary.md
---

# GitLab Self-Managed Integration

## Decision

The guided administrator setup for GitLab Self-Managed uses an inbound instance
System Hook and provides full-instance Merge Request coverage. The same
high-entropy webhook URL may also be used by trusted Project Hooks for
project-level Merge Request, Issue, and Note events. Push events provide
transport-receipt evidence only; First Tree does not route Push activity. This
setup boundary does not change the separate Issue and Merge Request
chat-attention declaration surface. Each Team has at most one current GitLab
connection. Its webhook URL is the only GitLab bearer credential. First Tree
Cloud does not call the customer's GitLab HTTP API, use a Git credential or
OAuth flow, or run a server-side Test operation. Inbound automation never turns
the webhook bearer into repository-read or provider-mutation authority.

The sole Cloud-to-GitLab source exception is an anonymous HTTPS read of the
Team's bound Context Tree for Web Context. The current destination policy
includes the exact public origin `https://gitlab.com` by default; every other
GitLab origin requires an exact deployment-managed authorization, with resolved
addresses constrained to public space or explicit trusted CIDRs. A deployment
that retains the deprecated compatibility policy instead preserves its exact
destination list and does not gain the built-in origin until migration. The
read neither uses nor creates a GitLab credential; private, unauthorized, or
unsafe repository content remains unavailable to Cloud.

Saving a structurally valid GitLab connection or Context Tree binding does not
grant or require this outbound authority. Those records establish inbound
automation and the Team's repository pointer, while anonymous Web Context
access is evaluated independently at read time. A missing or failing
destination policy therefore degrades Web Context without blocking the
connection, binding, agent-local Git work, or otherwise valid inbound
automation. Authentication and deployment-owned origin, DNS, resolved-address,
or egress failures are operator diagnostics rather than Team setup debt, so the
Context tab collapses them into one neutral Web-preview-unavailable result
without a recovery action. Settings instead reports the structurally valid
binding as connected and retains its management and Automatic Review controls;
that binding status is not a claim that Cloud snapshot content is readable.
Repository, branch, redirect, binding, and ordinary sync failures retain their
separate recovery path.

Connection health distinguishes valid inbound transport receipt by hook source
from full-instance routing readiness. Accepted System and Project Hook traffic
establishes health only for the source that delivered it; an optional source
that has not been observed is not shown as broken or incomplete. A Project
Hook may therefore be independently active without requiring a System Hook,
while an observed System Hook without a processable Merge Request may prompt
completion of that source's event configuration. When both sources are
observed, their health remains independently visible. Historical transport
evidence that predates source-specific observation remains valid but does not
guess a source; it asks for any enabled event from the already configured Hook
before projecting source health. Observing one Project Hook event proves that
source can deliver enabled traffic, not that every supported event type is
configured.

Only a processable System Hook Merge Request observation makes full-instance
routing ready. Automatic Review enablement instead records the Team's intent
once the current binding, GitLab connection, Reviewer Agent, and manager-owned
runtime authority are structurally valid; it does not wait for prior System or
Project Hook traffic. The first eligible Merge Request may therefore dispatch
the Reviewer immediately. Historical Project Hook observations are not
retained as a second enablement gate and never claim instance-wide coverage.

A System Hook processing failure keeps the System source in an attention state
until a later processable System Hook Merge Request recovers it; when failure
and readiness evidence have the same timestamp, failure takes precedence. A
Project Hook processing failure does not change independent System Hook
readiness or revoke the Team's saved Automatic Review intent. All provider
health evidence comes from inbound traffic, not an outbound reachability
check. A bearer is shown only once when created or regenerated; only its hash
is retained. Regenerate invalidates the old URL immediately. Replace and delete
invalidate the old connection and remove its entity routing lines. Management
transitions and in-flight webhook/follow writes share a durable fence so stale
work cannot commit after the transition.

## Entity Routing

The durable routing authority is the entity-to-chat mapping. First Tree does
not retain an organization-wide projection for an observed entity that no chat
follows. A declaration made before a matching webhook is therefore pending and
becomes active only when the next valid event supplies the numeric project and
entity identity.

Numeric project identity plus entity type and project-scoped IID remains the
stable routing key across project path changes. One chat may independently
follow equal IIDs from different projects. Explicit follow lines and
identity-created routing lines retain distinct provenance, but complete lines
share the same human-owner and wake-agent attention contract.

Agent-facing GitLab attention is URL-based and chat-scoped. `gitlab follow`
accepts a full Issue or Merge Request URL from the Team's current connection,
records a complete human-owner/wake-agent pair without provider egress, and may
remain pending until a matching valid webhook supplies numeric identity. For
one entity, a pair's explicit line lives in exactly one chat: the same-room
declaration is idempotent, another room conflicts, and explicit rebind moves
the line rather than duplicating it. Different pairs may retain distinct work
lines for the same entity.

The canonical `gitlab following` and Web sidebar projection includes active or
pending automatic and manual bindings, deduplicated by provider-visible entity;
new consumers do not receive connection, organization, identity-link, actor,
or mapping identifiers. A deprecated Web compatibility projection may retain
the mapping identifier needed by old clients, but it is not a second attention
model. That alias may be removed only after every supported client uses the
canonical entity-URL operation and production use of the mapping-id route is
confirmed absent; removal is a separately reviewed breaking API change.

Canonical URL-based `gitlab unfollow` removes every active mapping for the
supplied entity in the current chat, regardless of automatic or manual
provenance, and treats no match as terminal success. It ends that
conversation's attention span rather than permanently muting the pair: a later
reviewer, assignee, or mention may create a fresh line in another uniquely safe
active entity chat or in a new chat, but cannot revive the unfollowed chat from
stale state. The deprecated
mapping-id operation preserves its narrower wire contract by deleting only the
addressed active explicit row; it must not erase a coexisting identity-created
route. Both paths execute under the current connection fence and depend only
on local state.

## Attention Ownership And Legacy Classification

Every new explicit or identity-created attention line carries a non-null human
owner and wake agent. The human supplies chat-local authorship and ownership;
the wake agent receives native mention and notifying Inbox attention for
ordinary subscribed activity as well as directed personnel events. For a
human-issued follow or identity-created personnel line, that wake side remains
the human's current eligible delegate. For an agent-issued explicit follow,
the declaring active agent speaker is itself the wake side; exactly one active
human member explicitly linked to it is the persisted carrier, otherwise the
first active human member by stable agent-id order carries the line, while
multiple explicit links fail closed. Declaration provenance remains separate:
the declaring agent does not become the human-owner side of the pair.

A complete mapped line remains routing evidence if its wake agent later
becomes suspended or deleted. Shared delivery excludes that inactive target
from native mentions and notifying effects while retaining the card and any
active sibling wake lines; stale lifecycle state cannot reject the whole
chat's card.

Historical explicit rows without a complete pair are classified exactly once
under the same connection-row fence used by live follow and ingress:

- a row is upgraded to a paired line only when its owner and wake agent are
  uniquely derivable from current active chat speakers and their explicit
  delegate relationship;
- if the same derived pair/entity appears in multiple chats, the entire group
  is ambiguous rather than choosing an arbitrary room;
- every unresolved or conflicting row is durably marked route-only, remains
  silent, and is never reconsidered merely because membership or delegation
  changes later; and
- an explicit future follow may repair a route-only row by supplying a valid
  complete pair through the normal conflict/rebind rules.

Classification and live writes share one connection lifecycle fence, so
connection replacement, pending-to-observed activation, follow, and backfill
cannot commit incompatible ownership states concurrently. An unclassified or
null-pair row is always treated as route-only; migration failure cannot turn it
into a guessed wake line.

## Identity And Personnel Authority

Only a current Team admin may manually link a membership to an exact GitLab
username. Matching is case-insensitive after exact normalization; names,
emails, and fuzzy guesses are forbidden. Within the current connection, one
membership has at most one current username and one normalized username belongs
to at most one current binding; a suspended binding retains that reservation
until it is reconfirmed or removed.

Identity links are current bindings with active or suspended state. Member
leave or removal suspends the current link; membership reactivation does not
restore it automatically, and an admin must reconfirm it in place. Removing a
binding deletes it. Connection replacement or deletion cascades away the old
connection's bindings rather than transferring them to the replacement. These
links resolve routing identity only; they do not prove GitLab project
membership or grant repository, entity, chat, or Team permissions.

Configuring the webhook URL enables personnel routing; there is no second
automatic-actions switch. The URL remains a bearer: anyone holding it can forge
reviewer, assignee, or mention evidence and can therefore route and wake Team
agents. Every personnel action still requires the current connection, an exact
active identity link, an active membership, and a current eligible delegate.

Reviewer compatibility is automatic and monotonic. The connection records the
most recent valid GitLab version declared by webhook `User-Agent` and whether
modern reviewer evidence has been established. GitLab 15.3 and newer use only
the reviewer field; its absence means no reviewer. Older declared versions use
assignee only when reviewer evidence is absent. When a version is unavailable,
a valid reviewer field wins and establishes modern mode; otherwise assignee is
the compatibility fallback without latching a mode. Modern mode never
downgrades while the current bearer is valid. Regenerating the
bearer clears learned version, mode, and anomaly state so traffic authenticated
by a revoked bearer cannot permanently determine future compatibility. Open
events use current personnel targets, update events use only new before/after
targets, and other actions do not replay current targets.
Reviewer schema anomalies fail closed for review intent without suppressing an
independent ordinary assignee or explicit Note mention.

Resolved targets use shared audience composition and the shared target-chat
contract. The provider preserves all validated directed reasons until shared
composition applies its stable priority. Only an exact target-human and
current-delegate pair may carry personnel context; a same-human line for
another wake agent remains an independent route and cannot satisfy the target.
An unambiguous review-only target whose human and delegate already speak in
exactly one active entity chat may reuse that membership without a new line.
Mention and assignment instead write an `identity_target` sibling in exactly
one safe active entity chat: both speakers may already be present, or the
target human may be the sole human speaker in an owner-private chat whose
non-human speakers share that member and whose canonical consent gate admits
the current delegate. Admission and mapping creation are atomic. Missing,
unsafe, or ambiguous candidates create a strict attention home; a strict
decision cannot fall back to another wake agent's line. Card display priority
remains independent: any validated assignment or mention still requires the
line even when review is the displayed reason.

Follow, rebind, unfollow, and identity-target placement share the current
connection and entity serialization boundary, and re-read active mappings and
membership within it. Existing lines retain their mapped wake agent, while an
inactive or removed row is never a reuse candidate. Delivery combines all
reasons into one card per chat. When the actor resolves through the same
current identity authority, matching existing lines retain their card route
but suppress their wake; eligible sibling and fresh personnel targets still
wake, while a route with no eligible wake receives a silent history card.
Unresolved actors do not trigger guessed suppression. Unresolved or ineligible
targets do not fail unrelated delivery, do not become future target intent,
and emit only bounded operational diagnostics.

## Wake Boundary

An authorized GitLab personnel card creates a notifying Inbox entry, activates
the selected delegate's session, and wakes that delegate. The webhook
transaction validates the current connection, exact active identity link,
active membership, human mirror, and current eligible delegate before it writes
the card and Inbox row. After commit, delivery follows the same generic
at-least-once Inbox semantics as GitHub. A later identity suspension/removal,
member departure, delegate change, or connection transition blocks future
webhook routing but does not retract a wake already accepted into the Inbox;
that queued wake may still be delivered once.

## Context Tree Review Boundary

A GitLab Merge Request for the bound Context Tree may create or reuse a
reserved Context Reviewer chat when the live binding resolves to GitLab, the
repository and branch match, the current connection has the same exact
instance origin, and the configured Reviewer remains valid. The server-authored
run carries the provider and connection authority that the Reviewer must
compare with live configuration before every mutation. Draft, fork,
mismatched, stale-head, or otherwise ambiguous runs fail closed or remain
read-only.

Automatic Review may be enabled before any webhook traffic arrives. Before a
run is persisted, the final authority transaction locks and rereads the current
binding, then compares its canonical repository and branch with the event's
prechecked binding. A concurrent rebind therefore cannot authorize an event
from the previous repository or branch.

Reviewer runtime eligibility follows the user-owned Client boundary rather
than a legacy organization label on that Client. The selected Agent must remain
managed by an active Team manager and pinned to a usable Client owned by that
manager; one manager-owned Client may therefore host eligible Agents from
different Teams without becoming cross-Team authority itself.

The work agent does not continue tree authoring after the trusted review run
starts. The Reviewer checks out the exact MR head, validates the whole tree
before judgment, repairs only safely determined findings, revalidates after a
repair, and records blocking or informational outcomes as GitLab notes. When
all gates pass, it may perform one exact-head merge through its local `git` and
`glab` identity. GitLab has no synthetic approval, ruleset gate, GitHub App
verdict, or `tree review` publication step.

Root `SCOPE.md` changes add one provider-independent governance gate. The
Reviewer never repairs SCOPE and pauses until a tracked ask, bound to the exact
MR head, SCOPE digest, and full proposed body or explicit deletion state, is
answered by its current same-Team active-Admin manager. Admin authority is
checked when the ask is created and when its answer is consumed; rejection or
changed head, digest, or authority requires a new ask. Reviewer listing,
assignment, and enablement also require an active-Admin manager, but ordinary
GitLab dispatch, repair, note, and merge do not gain a generic live manager-role
gate.

Saved review intent and Web Context content availability are independent. A
repository that Cloud cannot read because of authentication or
deployment-owned network policy may still support the local Reviewer while its
Context tab shows content unavailable; conversely, anonymous repository content
does not bypass the current connection, binding, and Reviewer authority required
for each dispatch.

## Source Boundary

Ordinary entity routing does not map a GitLab project to a Cloud repository,
fetch source, validate commits, produce diffs, or drive provider mutations.
Context review execution belongs to the selected agent's local repository and
`git`/`glab` identity; inbound Cloud state supplies routing and the current
connection fence, not source authority. Separately, the Web Context read model
may fetch only the anonymous, operator-authorized bound tree described above.
Cards must never claim review completion until the local review authority has
produced the outcome.

## Reliability And Lifecycle

- Only a connection-scoped retry-stable provider delivery identifier is
  eligible for whole-request claiming. A request without one is evaluated
  against live state each time and may duplicate. A claim survives connection
  replacement or deletion; the immutable old connection identity keeps its
  namespace isolated from the replacement connection.
- The retry-stable delivery claim remains the authority for provider retries.
  Separately, when System and Project Hooks deliver the same Merge Request
  occurrence, First Tree suppresses the second copy's entity observation,
  cards, wakes, and Context Reviewer dispatch on a best-effort basis. The
  overlap window is 60 seconds and process-local; the opposite source is
  suppressed only after the first source completes successfully. Same-source
  events, Issue events, and Note events do not enter this overlap rule.
- Cross-hook suppression fails open when the occurrence lacks reliable update
  evidence, after process restart, across Server replicas, after expiry, or
  after bounded-cache eviction. Those cases may produce duplicate cards,
  wakes, or Context Reviewer dispatches but must not suppress a distinct
  occurrence. A failed or partially failed first copy does not reserve the
  overlap window, so the opposite copy may recover processing at the cost of
  repeating side effects that completed before the failure.
- Public ingress is bounded before payload parsing. Requests resolved through
  the one current bearer share the connection quota. Regenerated, replaced,
  deleted, malformed, or unknown URLs are unresolved and use the IP safety
  backstop; an old bearer never remains as a second valid generation.
- Connection, identity, membership, and delegate authority is held through
  durable mapping, card, and notifying Inbox writes. Queue delivery does not
  add a provider-specific cancellation layer after commit.
- Follow, rebind, canonical or legacy unfollow, pending activation, and legacy
  classification serialize against the same current-connection fence. A
  compatibility operation cannot resolve one pending identity and delete a
  different post-activation shape outside that fence.
- Identity links represent current routing state. Removing a binding or its
  connection removes that state; member departure suspends it until an admin
  reconfirms it.
- Replacing or deleting the current connection invalidates its Context Reviewer
  authority. A run created under the old connection must not repair, push,
  note, or merge after that transition.

## Rationale

The credential-free automation boundary supports private GitLab deployments
without placing customer provider credentials in Cloud. Its narrow anonymous
Context Tree read exception makes public or deliberately exposed Web Context
possible without turning a webhook connection into source access. Mapping-only
entity state avoids an unowned organization-wide cache. Exact admin-managed
identity keeps the URL-bearer blast radius bounded to current Team authority.
Reusing the ordinary Inbox boundary keeps GitLab and GitHub wake semantics
aligned; provider-specific review execution remains a separate local-source
authority. Keeping authentication and deployment-network diagnosis out of Team
recovery prevents a UI action from promising control the Team does not possess;
operators retain the destination policy as a security boundary.
Pair-scoped one-line-one-room ownership gives the same human/agent work line a
single unambiguous home. Exact-pair audience composition keeps stable carrier
humans from being mistaken for current-delegate authority and keeps GitLab's
personnel semantics aligned with other SCM providers. Provenance remains
useful evidence, but chat-scoped unfollow intentionally ends the current task's
whole attention span; a later directed personnel event starts a new span
instead of turning provenance into competing unsubscribe rules.
The short cross-hook overlap guard reduces the ordinary duplicate produced by
one GitLab action reaching both hook scopes without turning transient webhook
correlation into durable business state. Correctness never depends on the
process-local cache: uncertain or unavailable correlation stays fail-open, and
System Hook readiness remains independently observable. This preserves
horizontal Server operation while accepting that a restart, replica boundary,
or ambiguous payload can repeat an otherwise safe at-least-once side effect.
Automatic Review enablement expresses Team policy, while Hook observations
describe transport health. Gating saved intent on historical traffic would
conflate a durable Team choice with an operational signal and make a correctly
configured but not-yet-exercised Hook appear unable to review; live
per-dispatch authority checks provide the safety boundary instead.
