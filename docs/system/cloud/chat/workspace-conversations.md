---
title: "Workspace Conversations"
description: "Workspace conversation list, speaker and watcher membership, per-user chat state, engagement, attention signals, and local read/cache behavior."
soft_links:
  - /system/cloud/chat/messaging.md
  - /system/cloud/chat/inbox-delivery.md
  - /system/cloud/chat/sessions-and-status.md
  - /system/cloud/web-console.md
  - /system/cloud/automation/scm-webhook-routing.md
  - /system/cloud/automation/github-webhook-routing.md
  - /system/cloud/automation/gitlab-integration.md
  - /product/surfaces/workspace-operating-model.md
---

# Workspace Conversations

## Decision

The Workspace conversation surface is a projection over chat history,
membership, per-user state, and runtime status. It must not grow a separate
conversation model; durable chat semantics stay in messages and membership, and
runtime liveness stays in session status.

## Membership And User State

`chat_membership` records the structural relationship between an agent and a
chat:

- speakers are participants who can send, receive, and be addressed;
- watchers are derived observers, normally managers of non-human speakers who
  are not themselves speakers.

`chat_user_state` records private per-user/per-chat state such as read anchors,
unread mention count, open request count, and engagement. Keeping it separate
from membership lets a person move between speaker and watcher roles without
losing read state or archive choices.

Speaker removal is symmetric within a chat: a speaker may remove any other
speaker, whether human or non-human, without needing an organization role or
management relationship to the target. A speaker does not remove themself
through that operation; self-removal remains the explicit leave transition.
Watchers and supervisor-only viewers can inspect the conversation but cannot
change its speaker roster.

Removing a speaker changes structural membership and recomputes any derived
watcher relationships; it does not erase the chat's message history. If the
removal leaves only the viewing speaker, Workspace keeps the conversation
history and participant controls available while presenting the composer as
having no addressable recipient. Ordinary sending remains unavailable until
another speaker is added, preserving the rule that a message must reach
someone rather than becoming a silent post to an empty room.

## Chat Self-Description

Every chat carries two chat-level self-describing fields, distinct from
per-user state: `topic`, a short label the conversation list shows, and
`description`, a running summary of what the work is and where it currently
stands. Both are set through the same metadata operation and apply to the chat
for everyone, not to one viewer.

Description exists so an agent returning after a context reset — or a teammate
scanning the conversation list — can reconstruct a thread's current state
without replaying its message history. It is the durable self-location
primitive when one agent holds many concurrent chats: the agent reads
descriptions across the list to decide which thread a task belongs to, then
drills into history. The agent runtime surfaces both each turn, so they
double as the prompt-visible "where am I" signal.

The two fields differ in how often they should change, and that asymmetry
is deliberate. Topic is a **stable locator**: once set it stays put, because
both people and agents find a specific chat by its topic and a name that
keeps shifting defeats that. It is renamed only when the chat's subject
genuinely changed and the label is now wrong — not to reflect progress.
Description is the opposite: it is the **present-state paragraph, rewritten
in place as the work moves**, so it is expected to change often. Current state
lives in the description; the topic carries identity. The message history
remains the durable log behind both.

That paragraph is a **current-state brief, not a work log**. Its first line
stands alone — the current result or judgment plus what it means for the
reader, on its own line, because the collapsed desktop bar below previews
exactly that line — and the rest carries only what makes it trustworthy: one next
step while work is in flight, what the work waits on while it is blocked, the
conclusion once it is finished. It is rewritten from blank on each write
rather than appended to, and it excludes stage history, plan and progress
lists, and process metadata such as commit identifiers, test counts,
reviewers, sub-agents, CI jobs, and commands run. Two forces set that shape.
The reader is switching between chats and needs a judgment they can act on
without replaying history, so a summary that recounts how the work proceeded
costs them the thing they came for. And every genuine description change
advances the real-work recency signal below, so process noise does not just
dilute one summary — it reorders the conversation list for everyone. The same
reasoning bounds when to write: on substantive state change, not on routine
tool steps, with a mandatory final rewrite into terminal form so a finished
thread never reads as still in flight.

The description is authored Markdown, rendered verbatim in the sidebar and the
agent prompt, so its structure is part of the authored content the same way a
message body's is. A set-description surface that can detect a value whose
newlines arrived as literal `\n` escape markers instead of real newline
characters rejects it before the write when it is evidently multi-line —
persisting that shape would make the stored description differ from the intended
Markdown and render as one long line with visible `\n` tokens. The correction
belongs before the write, not in UI rendering, and the malformed value is
refused with a path back to real newlines (stdin/heredoc, or shell newline
quoting). This mirrors the message-body guard in
[messaging.md](messaging.md); detection stays narrow so prose that merely
mentions the token still saves.

Authority to set topic and description is concentrated on the chat's
**owner**, and an agent counts as the owner in two cases: it created
the chat itself, or the chat has no agent owner present — the chat was
created by a human (Web-console and GitHub-minted chats both record the
human agent as owner) or its creating agent has since left. In those
chats every worker agent acts as the owner's delegate and carries the
owner's write authority. The agent-scope write path is owner-gated on
that definition; an agent that is a mere member of an agent-created
chat whose creator is still present is refused. Both fields are single
chat-level values applied for everyone, so opening them to any speaker
outright invites churn and conflicting edits; concentrating them on the
owning side keeps one party accountable for what the chat is and where
it stands. The delegate relaxation is what keeps the gate compatible
with how work chats actually live: humans own the chats they mint but
do not run the agent write path, and an owner that left a chat cannot
maintain it — without the relaxation such chats would have no practical
writer for their self-location metadata at all. The human/web write
path stays participation-gated rather than owner-gated, so a managing
human (or org admin) can still rename or re-describe a chat from the
console — operability for people is not sacrificed to the agent-side
concentration.

GitHub-originated chats keep a server-synced topic bound to the upstream
entity; description stays owner-maintained even on those chats.

## Conversation List

Workspace rows are filtered projections, not separate records. The default view
shows the current user's conversations; admin/all and grouped views expand that
projection. Common filters include unread state, engagement, origin, watched
conversations, and conversations involving selected agents.

Conversation origin is intentionally coarse: manual, SCM-originated (GitHub or
GitLab), or agent-originated. Provider entity type and binding details belong
to the automation domains, not to a new chat type; agent origin is provenance
for a task split, not a distinct chat data model.

Conversation-state signals combine several projections:

- unread attention from explicit mentions — including an agent's deliberate
  plain reply addressed to a human — for human stakeholders;
- open requests that still need a human answer (cleared by explicit
  resolution — the target human's web answer only; an agent cannot resolve —
  never by mere discussion replies);
- failed or busy managed agents surfaced from per-chat session status.

These signals may be displayed differently across badges and detail panels, but
they must all flow from the shared projections above. They are distinct user
meanings: open requests need a decision, unread mentions carry an update, and a
failed managed agent needs recovery.

The conversation list favors a stable order. Ordinary rows rank by **recency of
real work** — a single per-chat activity signal advanced only by a new message
or a genuine description change, and never by a topic rename, a read, a pin, an
archive, a participant change, or transient runtime busyness — so the order does
not churn on awareness alone.

Pinned chats form the only tier above the recency stream. The tier is extracted
across the whole **matching** set, not only rows already loaded, and is private
to the viewer. Pinned chats come first and the remaining chats follow; both
groups order by real-work recency.

Unread, recovery, and open-request state never create ordering tiers. Each is
shown with its own row icon so users can distinguish an update, a question, and
an agent error without the list moving underneath them. When states overlap,
their icons coexist; one state never suppresses another. Recovery remains
visible on the affected chat and does not enter the request-review queue.

Need you is a fixed entry above Pinned, not a conversation row group. Its number
is the exact count of open request messages directed at the current human across
their active chats — several questions in one chat count separately. Archived
and deleted chats contribute neither rows nor count; restoring a chat to active
makes its still-open requests eligible again. At zero the entry shows no number
and cannot be opened, but only a successfully confirmed zero may produce that
empty state. While the count is loading it is unknown and the entry remains
non-actionable; when the count is unavailable, the entry stays reachable and
retries its own fetch so the user is never shown a false empty queue. Opening
the entry navigates to the oldest open request's chat with a transient queue
session (see [messaging.md](messaging.md)): the chat takeover is the single
answering surface, and there is no separate review page. This separates
"answer my pending questions" from "sort my chats" while preserving one source
of truth for request lifecycle.

## Engagement

Engagement is user state with three durable meanings:

- `active` means the conversation should appear in the user's working set;
- `archived` hides idle or completed conversations that no longer belong in
  the user's working set but can be revived by new activity;
- `deleted` is sticky and should not be revived automatically.

Because engagement is private, a change must converge the same viewer's
conversation-list and Need you projections across their open tabs and devices
without changing another member's view.

People may delegate a manual archive to an agent that speaks in the target
chat. Speaker membership is the authority boundary, matching the agent's
structural chat inventory; ownership is not required and watcher status is not
enough. Delegation is explicit: an agent archives only when a person asks it to
archive that chat, never by default or merely because work has finished. The
resulting archive belongs only to the signed-in human's engagement state. It
does not change chat membership, the runtime agent's own state, or another
participant's view, and the structural inventory may continue to show the
archived chat.

Automatic archive is a cleanup policy over projections, and it is limited to
SCM-originated conversations. Origin is only the eligibility boundary: manual
and agent-originated chats stay active until a user archives them, even when an
SCM entity is later followed or otherwise bound into the chat.

After the shared idle threshold, every GitHub mapping and every active GitLab
mapping participates in one all-terminal decision, regardless of which provider
created the chat. A mapped conversation may archive for a human only when a
complete provider attention line assigns an entity to that human. Legacy GitLab
route-only mappings still guard entity state but never infer an owner or an
archive target, so a conversation with only those mappings fails safe and stays
active. When no SCM mapping remains, an acknowledged human view may archive.

An open request blocks automatic archive for the whole conversation. Recent
activity and working or blocked runtime sessions also keep the affected view
active. Unread attention remains an awareness signal that must be inspected,
but it does not by itself mean the underlying work remains active or block
automatic archive once every mapped entity is terminal and no unresolved
action remains. This keeps the active set aligned with unfinished work rather
than the read state of terminal updates. The archive changes engagement only:
it does not mark the update read or discard the message. A later provider or
chat activity can revive an archived view, while `deleted` remains sticky. When
an agent archives the current chat for a person, it must deliver the completion
reply before changing engagement; any message sent afterward is later activity
and revives the view.

## Local Cache And Read Anchors

The Web client keeps a local message cache so reopening a chat can render recent
messages immediately, then merge with the server response. The server copy wins
on conflicts, and a visible history-gap marker is used when the cached window
and server window no longer overlap.

The read anchor is frozen at chat-open for the visit. New-message dividers and
"new messages" pills compare against the merged ordered timeline, not message
id lexical order. Session events and live runtime output are intentionally not
cached as chat messages because they are session-scoped traces.

## Timeline Pair Filter

The chat timeline supports a viewer-local pair filter: show only the
conversation between the viewing human and one agent they have actually
exchanged addressed messages with. Filtering is a display projection over the
loaded messages, never a server query or shared chat state, because what one
member wants to focus on says nothing about the chat itself. Two variants share
the mechanism and differ only in persistence: an explicit choice from the
filter control is per-user, per-chat browser-local state that survives reloads,
while the ask-review "show earlier chat" handoff applies the same narrowing as
transient navigation state that any ordinary route into the chat clears. The
default is always the full timeline.

The filtered view must never weaken correctness-bearing derivations. The rule
is checkable per consumer: anything that decides **state** reads the unfiltered
message set — blocking-question derivation, open-request composer gating,
answer surfaces, and read-anchor persistence. The read anchors' exact bound
applies to LOCAL TIMELINE anchors: every persisted or session anchor —
enumerated today as the durable known-tip watermark, the persisted scroll
anchor, the live session high-water, and the new-message divider anchor; any
future local anchor joins the same list — may advance up to, but never past,
the message immediately before the oldest NOT-RENDERED message in the loaded
window, and never regresses a previously persisted value. "Hidden" is defined
by rendering, not by the filter alone: truncation layers stack (a blocking
question hides everything after it), and a message the member never saw must
stay unknown no matter which layer hid it. The bound equals the true tip when
nothing is hidden, so an active filter that hides nothing persists normally. A
plain freeze also satisfies "never past" but re-flags already-read visible
messages as new on every visit of a persistently filtered chat, so the bound —
not the freeze — is the intended implementation. When no anchor is safe (even
the first loaded message is hidden), nothing is persisted rather than a
narrowed pair.
Anything that directs **attention within the visible view** counts only the
filtered projection — the new-message pill and unread divider — so a hidden
arrival can neither strand an unclearable signal nor be silently marked seen.
Session events are hidden entirely while the pair view is active: they carry
no pair attribution, and showing the selected agent's work done for someone
else would silently break the pair guarantee. The pair-only guarantee also
binds the "no third party" shortcut: it may keep unaddressed pair messages
only when both current membership and the loaded history itself are free of
third-party traces — current membership alone cannot prove a shrunken group
was always a two-person conversation.

## Constraints

- Topic and description are chat-level self-description carried on the chat,
  not per-user state; conversation-list projections and any future Web
  surfacing read them from the chat, and a description reflects present state,
  not an append-only log.
- The agent write path for topic/description is owner-only, where "owner"
  means the creating agent — or, when no agent owner is present in the chat
  (human-created chats and chats whose creating agent left), any worker agent
  acting as the owner's delegate. The human/web write path stays
  participation-gated so a managing human can still rename from the console.
- Topic is a stable locator — set once, renamed only when the chat's subject
  genuinely changed; description tracks present work state and is rewritten in
  place whenever that state substantively changes, including a final rewrite
  into terminal form. Current state goes in the description, never the topic;
  a description that accumulates stage history, progress lists, or process
  metadata is drift, not detail.
- The conversation list stays stable: pinned chats come first and all other
  chats follow, with each group ranked by the real-work recency signal (advanced
  only by a new message or a genuine description change, never by a rename, a
  read, a pin, an archive, or runtime busyness). Unread, open-request, and
  managed-agent recovery state use distinct row icons but never re-order the
  list.
- Need you is a fixed entry above Pinned, backed by the exact current-human
  open-request count across active chats rather than a chat count. Loading
  keeps the entry disabled as unknown; a confirmed zero renders the disabled
  empty state, while failure keeps the entry reachable as its own retry.
  Opening it lands on the oldest open request's chat with a transient queue
  session; answering there is owned by the chat takeover contract in
  [messaging.md](messaging.md). Recovery and unread state remain outside it.
- New Chat should seed one default agent when it can do so safely, but the
  default must represent manual conversation intent rather than runtime
  presence or automated routing. Explicit participants from the entry point win
  first. Otherwise, the Web client may remember the first agent chip from the
  user's last successful manual New Chat send in the same browser and
  organization, including sends that started with multiple participants; this
  starter-agent memory is a local convenience, not a cross-device preference.
  The send action is the durable manual-intent signal; later chat history and
  membership can be polluted by automation or group expansion. The server must
  validate the remembered agent against the caller's current visible, active,
  addressable agent set before the chip appears. When no
  remembered agent is usable, the server may return a deterministic fallback
  from the caller's visible active addressable agents, preferring the caller's
  own earliest-created active agent before organization-visible agents. Manual
  New Chat does not fall back to delegate; delegate remains for automated
  incoming work. The default must not infer from GitHub / automation-originated
  chats, watcher-only rows, runtime presence, merely the last opened chat, or
  arbitrary group membership after a chat's initial manual send.
- Watcher status is observability, not delivery eligibility.
- Speaker-removal authority follows chat speaker membership, not organization
  role, agent management, or watcher visibility. Any speaker may remove
  another speaker; self-removal stays on the leave path.
- Removing the last other speaker must not hide the conversation or its
  membership controls. History remains inspectable, and the composer exposes
  a no-recipient state until another addressable speaker joins.
- Open requests clear on explicit resolution (the target human's web answer
  only — an agent cannot resolve), not on read or on threaded replies.
- Archived conversations can be revived by new chat activity; deleted rows
  cannot.
- Workspace UI should link to domain-owned semantics rather than inferring them
  from local cache shape or route-specific state.
- The Web running-summary surface (the chat `description`, shown between the
  header and the message stream) presents as a persistent collapsed bar that
  expands to a **non-modal overlay** floating over the message stream — never a
  second in-flow scroll region stacked above it. An in-flow expanded panel
  strands wheel/touch input that lands on it (no scroll target under the cursor)
  and reflows the message list when it opens; the overlay keeps one scroll
  surface per visible region and leaves the messages in place. Consistent with
  the awareness-not-demand principle, the overlay is non-modal (no scrim): it
  informs, it does not intercept.
- Mobile presents the same `description` as the first in-flow Current state card
  in the selected conversation timeline. Short summaries render in full; long
  summaries initially show four lines and expand in place. The card is not
  sticky, does not cover messages, and does not create a nested scroll surface.
