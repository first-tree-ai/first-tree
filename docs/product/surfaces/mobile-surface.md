---
title: Mobile Surface
description: "Phone-first work surface (Chat/Team/Me) with a unified active-chat list, bounded triage actions, and a closed-by-default capability scope."
soft_links:
  - /product/surfaces/surface-model.md
  - /product/surfaces/workspace-operating-model.md
  - /product/surfaces/workspace-detail-model.md
  - /product/surfaces/team-and-agent-model.md
  - /system/cloud/web-console.md
  - /system/cloud/chat/messaging.md
  - /system/cloud/release/channels-and-updates.md
  - /system/cloud/release/verification.md
---

# Mobile Surface

## Decision

The mobile surface is a phone-first work surface, not a shrunken management
console. Its top-level navigation is `Chat / Team / Me`, and its capability
scope is **closed by default**. Only Chat, Team, Me, and explicit handoff
primitives (`Open on desktop` / `Configure on web` / `Copy setup link`) are in
mobile scope. Everything else is denied on mobile by default and remains a Web
responsibility: agent creation and configuration, runtime/model/environment/
tools/repositories, GitHub/Resources/Context Tree setup, organization/billing/
security administration, complex onboarding, and create/join/invite/leave team.

Admission into mobile scope is a deliberate product-scope decision, not a
per-change reviewer call. This node is the authoritative gate: a capability
enters mobile scope only when that decision is explicitly recorded here. A
delivery-side `Mobile scope: allowlisted / handoff / no-op / needs decision`
marker and any accompanying CI gate reference this node; they do not admit a
capability by implication, and neither does a proposal draft or a code label.

Chat defaults to the complete Active conversation set. It is one stable place
to find pinned, unread, running, failed, question-bearing, and quiet work:
quick views may narrow the list to Unread or Pinned, while a filter sheet
changes status among Active, Archived, and All and may narrow the result to
watched work. Private pins come first and all other chats follow; each group
orders by real-work recency. Unread, open-request, and recovery state use
distinct, coexisting icons but do not reorder the list.

Chat cards admit a bounded personal-triage action sheet through long press.
Cards do not expose a visible overflow trigger or swipe actions; tapping still
opens the full conversation, and keyboard context-menu input and right-click
provide equivalent non-touch access. Movement or scrolling cancels a pending
long press, and a completed long press must not also open the chat. Active chats
allow Pin/Unpin and Mark read/Mark unread. Archive is available only after the
chat has no open request, failed managed agent, or in-flight turn. Archived chats allow only Pin/Unpin and
Unarchive, and Chat provides an Archived recovery view. Delete, retry, reassign,
rename, and copy-link actions remain outside mobile scope.

Need you is a fixed entry at the top of Chat, not a top-level tab or quick-view
filter. It displays the exact number of open requests directed at the current
human and opens the chat holding the oldest request with the same transient
queue session as desktop. While that count is loading, the entry is disabled as
unknown; a confirmed zero renders the disabled no-questions state, while a load
failure keeps the entry reachable as its own retry. Submit and Skip advance
through requests by resolving them; Ask agent keeps the current request in place
for constrained clarification. The Chat card itself does not duplicate these
actions.

Chat cards keep one stable content hierarchy so status does not replace the
conversation's meaning. They prioritize the current-state summary and fall back
to the latest meaningful message; unread, working, failure, and open-request
state remain compact row cues.

The selected conversation presents the current-state summary as the first
in-flow card in the message timeline. Short summaries render in full and long
summaries clamp to four lines until expanded. The card is not sticky, does not
cover messages, and does not create a nested scroll surface.

Selected-work evidence stays reachable through the shared chat-body timeline,
mobile Chat detail, and contextual Web handoff. Mobile Chat detail admits a
read-only list of GitHub entities followed by the selected chat. The list is the same webhook-synchronized local projection used
by Workspace, links to GitHub for complete entity workflows, and does not admit
Follow, Unfollow, live GitHub fetching, or GitHub configuration on mobile.

## Rationale

Default-deny protects the mobile surface's reason to exist. First Tree's phone
value is catching and continuing agent/team work — see what needs me, answer,
judge a failure, hand off. Replicating the Web configuration surfaces would turn
mobile into a slow administration console. Framing the boundary as an allowlist,
rather than re-deciding every feature, keeps desktop-first work from paying a
repeated mobile tax while still preventing mobile from becoming an afterthought.

Scope admission is centralized in one authoritative node because it decides what
the mobile product is: it is a product boundary rather than an implementation
detail, and it must be applied consistently across many future changes rather
than drifting per reviewer.

One Chat surface avoids making people predict whether a conversation belongs to
an urgency feed or a complete list before they can find it. Need you is a
deliberate action from that surface, not a second top-level destination or a
chat-sorting rule. Pins stay predictably above ordinary recency because they
express durable user intent, while unread, open-request, recovery, and working
state remain evidence rather than unstable sorting signals.

List cards optimize scan and navigation while bounded personal triage lets a
person keep that list useful from a phone. Long press preserves card density and
keeps ordinary tap behavior predictable; its keyboard and context-menu
equivalents prevent the hidden gesture from becoming the only accessible path.
The archive guard preserves the attention contract: unresolved judgment,
recovery, and running work cannot be hidden through a quieter list surface.
Destructive and operational controls remain on Web so the action sheet does not
grow into a second management console.

The stable card hierarchy balances mobile comprehension with list density. A
current-state summary is more useful for choosing among ongoing threads than an
isolated latest message, and separate state icons convey actionability without
replacing that context. Keeping the detail summary in flow preserves one natural
timeline and one scroll surface.

Need you preserves the complete question and choices, including attached
evidence, rather than becoming a blind one-tap approval. The original chat is
visible behind the takeover; **Show earlier chat** hides the card and focuses
the timeline on the pair, with the full timeline one action away. Its placement
inside Chat keeps navigation simple while retaining a focused cross-chat queue
flow. Read-only followed GitHub entities serve the
same goal in Chat detail: they make selected-work evidence inspectable without
copying GitHub management into mobile.

Closed-by-default scope is what makes production availability safe to authorize:
widening the set of release channels the surface ships on does not widen its
capability set, so the scope decision reduces to the bounded scope already
established above rather than a new capability review. Scope alone does not
establish that the production experience, auth entry, and Chat attention
quality are acceptable, nor that the cross-process channel behavior works end
to end — that is the surface owner's staging acceptance, recorded when mobile
is enabled or re-enabled on a production channel. Because release-channel
admission crosses process boundaries and has no automated cross-process guard,
that acceptance stays a manual staging-exercise requirement rather than a
guarantee this node can assert on its own.

## Constraints

- Production availability is authorized under the closed-by-default scope
  above: the mobile surface may ship on the production release channel, not only
  dev and staging. Scope authorization does not by itself clear a rollout:
  enabling or re-enabling mobile on a production channel requires the surface
  owner's staging acceptance of the mobile IA, auth entry, and Chat attention
  quality, recorded in the product delivery PR that carries the enabling change
  — not in a Context Tree PR, which is derived from that source. Routine
  production deploys that do not change mobile's channel availability do not
  re-trigger it. This node governs that product decision; the concrete
  per-channel availability is a release fact that belongs in the release
  context
  ([channels-and-updates.md](../../system/cloud/release/channels-and-updates.md))
  rather than this node.
- A mobile route must never dead-end. While the release channel is still
  resolving, the client renders neither shell so nothing flashes; once settled,
  a server reporting no usable channel recovers a direct mobile-route visit to
  the desktop root.

## Cross-Domain

The mobile surface reuses Workspace's list and attention contracts described
above. It also preserves the Workspace detail model's rule that a review action
can expand back to evidence.
Its GitHub list uses Cloud's existing chat-entity mapping and webhook projection
rather than creating a mobile-specific source of truth. It presents the same
human-plus-agent Team model. This node is the canonical durable boundary for
mobile scope and its admission gate; archive/supporting designs are evidence
only and do not govern admission.
