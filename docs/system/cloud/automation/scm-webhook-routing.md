---
title: "SCM Webhook Routing"
description: "Provider-neutral authority, normalization, claim, and per-chat planning boundaries for SCM webhook delivery."
soft_links:
  - /system/cloud/automation/NODE.md
  - /system/cloud/automation/github-webhook-routing.md
  - /system/cloud/automation/gitlab-integration.md
  - /system/cloud/chat/messaging.md
  - /system/cloud/chat/inbox-delivery.md
---

# SCM Webhook Routing

## Decision

SCM providers share an entity-attention application layer after
provider-specific ingress authority and raw payload validation. Each provider
contract states what that authority proves; the shared layer does not equate
URL-bearer possession with provider origin or payload integrity. Provider
adapters emit a normalized envelope whose entity observation is independent
from its optional semantic event, plus provider-backed storage operations. Raw
GitHub or GitLab fields do not cross that boundary.

The shared layer owns the business invariants that must not drift between
providers:

- optional whole-request claiming when the provider supplies a retry-stable
  delivery identifier;
- a complete attention line that separates its human owner, wake agent, chat,
  entity, and provenance;
- audience composition that preserves every distinct existing or legacy route,
  lets only an exact human-and-wake-agent pair carry personnel context, and
  applies one stable priority when a provider reports several directed reasons;
- binding-pair resolution plus the pair-scoped follow state machine: same-room
  idempotency, one-line-one-room conflict, atomic rebind, and duplicate/race
  convergence;
- personnel target-chat policy with three explicit outcomes: an unambiguous
  review-only target may reuse existing dual-speaker membership without a new
  line; an assignment or mention may reuse one safe entity chat only while
  writing its exact sibling line; every absent, unsafe, or ambiguous candidate
  creates a strict attention home. The decision remains explicit until
  provider storage executes it, so a strict target cannot fall back to another
  wake agent's human-scoped line;
- a provider-neutral entity-state and semantic-event vocabulary, including the
  separation between projection-only observations and activity that merits a
  card;
- combining entity followers and personnel targets for the current processing
  pass without collapsing distinct attention lines;
- separating card routing from wake eligibility, so actor-owned existing lines
  retain their shared activity card while their matching wake is suppressed;
- grouping all routed reasons by chat and writing at most one card to each
  chat per processing pass; and
- sending the resulting trusted card through the generic message system.

Provider code continues to own its ingress authority, raw payload
interpretation, capability compatibility, connection and installation
lifecycle, stable external identity, mapping persistence, provider
projections, and card content. Provider storage callbacks execute the shared
follow and target-chat decisions; they do not reimplement those state machines.
Provider-level task capabilities remain discriminated and opaque to shared SCM:
the shared planner may carry them, but only their provider interprets or
authorizes them. There is no universal webhook, credential, identity, or
entity-record store.

## Reliability Boundary

A retry-stable delivery identifier may claim the whole normalized event. A
provider that cannot prove such an identifier takes the explicit no-claim path;
the shared layer does not derive an identifier from a mutable payload or
request-local UUID.

A duplicate claim suppresses the whole request. An uncaught top-level failure
best-effort releases a fresh claim before the error is returned, while an
isolated failure delivering one chat does not reopen the whole request and
duplicate successful chat deliveries. This is deliberately a bounded
at-most-once guard, not a queue, lease, replay scanner, or per-card idempotency
system.

## Delivery Constraints

- Entity followers and personnel targets are planned together so one event
  cannot write duplicate cards to the same chat.
- A non-legacy line always carries both its human owner and wake agent. A
  provider may retain explicitly classified legacy route-only data for safe
  migration, but that route is silent and cannot be interpreted as a wake
  line.
- A line remains complete routing evidence when its recorded wake agent later
  becomes inactive. Delivery keeps the shared chat card and any eligible
  sibling lines, but only active wake targets enter native mentions and
  notifying Inbox/session effects. If no live wake target remains, the trusted
  card may still land silently; a stale line must not reject the whole card.
- For an agent-issued explicit follow, the calling active agent speaker is the
  wake side. Exactly one active human member whose delegate relationship
  points to that agent is the human representative; when no such relationship
  exists, the active human member with the first stable agent id represents
  the line. The representative is the persisted human carrier, not the action
  author or wake target. Multiple explicit links to the same agent are
  contradictory and fail closed. A human-issued follow continues to require
  that human's active delegate as its wake side.
- A personnel target is satisfied only by an existing line for the exact
  target-human and current-delegate pair. A line that merely uses the same
  human as its stable carrier remains a valid independent route, but a different
  wake agent on that line cannot stand in for the current delegate.
- A fresh personnel target considers only currently active chats for that
  provider entity. Review-only delivery may reuse a chat without a line only
  when exactly one candidate already contains both the target human and current
  delegate as speakers. An assignment or mention instead persists an exact
  sibling line in exactly one safe candidate: either both speakers are already
  present, or the target human is the sole human speaker, every non-human
  speaker has the same owning member, and the canonical private-agent consent
  boundary admits the current delegate. No candidate, multiple candidates, or
  a foreign-owner membership shape creates a strict new home. Manager identity
  is an admission boundary only, never an attention, deduplication, or routing
  key.
- Candidate selection, any delegate admission, and the exact mapping write are
  one atomic state change. Follow, rebind, unfollow, and webhook-created lines
  for the same provider entity share one serialization boundary and re-read
  active mappings and membership inside it. An unfollowed or rebound chat is
  therefore not revived from a stale webhook snapshot, and no mapping may
  commit unless its wake agent is a speaker in the selected chat.
- Multiple reasons in one chat retain their distinct routing evidence; card
  context applies the shared `review_requested`, then `mentioned`, then
  `assigned` priority instead of depending on provider, database, or payload
  iteration order. That display priority is independent from persistence: any
  validated assignment or mention in the reason set still requires an exact
  line even when review is the displayed reason. Provider adapters preserve
  all validated cross-reason candidates until shared composition derives both
  results.
- Actor echo is based only on a provider identity that resolves through the
  provider's current authoritative identity link. Unknown or external actors
  do not trigger guessed suppression. A matching existing line remains a card
  route but is wake-ineligible for that event; eligible sibling lines still
  wake, and a route with no eligible wake produces a silent history card. A
  fresh directed personnel target remains wake-eligible because it may be the
  only signal that creates the target pair's work entry.
- Chat membership, message fan-out, Inbox state, notification, and post-commit
  behavior remain generic messaging concerns. Provider authority determines
  whether a notifying row may be written; after commit, the generic Inbox
  at-least-once contract owns its delivery.
- GitHub's settled follow and wake semantics remain defined in
  [github-webhook-routing.md](github-webhook-routing.md); GitLab's ingress-time
  personnel authority and wake semantics remain defined in
  [gitlab-integration.md](gitlab-integration.md).

## Rationale

Sharing attention-line ownership, exact-pair audience composition, target-chat
policy, and the per-chat planner prevents providers from drifting on the same
user action. Exact-pair matching is necessary because a persisted human may be
only the stable carrier for an agent-issued line; human-only matching would
silently replace the current delegate with an unrelated wake agent. Keeping
credentials, wire schemas, stable external identities, persistence, and task
capabilities provider-owned avoids a lowest-common-denominator abstraction and
keeps security decisions next to the authority that proves them. Safe
co-location is narrower than human- or manager-scoped reuse: it preserves every
independent line while avoiding a second chat only where entity identity,
membership, consent, and uniqueness prove one existing collaboration home.
