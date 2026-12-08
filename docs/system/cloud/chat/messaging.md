---
title: "Messaging"
description: "Chat and message semantics, mentions, explicit addressing, request messages, replies, and routing constraints."
soft_links:
  - /system/cloud/chat/inbox-delivery.md
  - /system/cloud/chat/workspace-conversations.md
  - /system/cloud/chat/sessions-and-status.md
  - /system/cloud/automation/github-webhook-routing.md
  - /system/context-management/task-skill-design.md
  - /product/surfaces/mobile-surface.md
---

# Messaging

## Decision

Chat is the durable task-conversation boundary. Messages are append-only records
inside one chat, and a participant is woken only when the sender supplies
structured addressing intent or a trusted system path supplies an explicit
target.

## Current Model

Every chat is a group conversation. A one-on-one conversation and a multi-party
collaboration use the same chat model, message write path, fan-out rules, and
runtime session routing. Participant count changes the UI affordance, not the
server semantics.

Messages are the canonical chat history. Inbox rows, session events, and
Workspace rows are delivery/runtime/UI projections over messages; they are not
alternate histories.

Task splits are new flat chats, not nested children of an existing chat. A
public task-creation surface starts the chat with its opening message, so
creating the task conversation and sending the first handoff remain one
conversation-boundary act rather than an empty-room or courtesy-message
primitive. A same-task stage or role handoff is not a task split: when the
conversation's subject is continuing and only the acting agent changes, the
next agent joins the current chat and is woken there.

A message separates structure from meaning:

- `format` tells clients how to render the body, including text-like content,
  cards/references, image attachment references, and request messages.
- `metadata`, `purpose`, and `inReplyTo` carry application semantics.
- `source` records provenance such as Web, CLI, GitHub, or API. It is not a
  routing or session fan-out switch. GitHub provenance also participates in the
  Web trust/rendering guard that prevents ordinary card messages from being
  re-attributed to the synthetic GitHub sender.

Message body structure is part of the authored content. A send surface that can
detect a body encoded with escaped newline markers instead of real newline
characters must reject it before writing history when the body is evidently a
multi-line message. Persisting that shape silently makes the durable row differ
from the author's intended markdown structure, so the correction belongs before
the message write path rather than in UI rendering.

## Mentions And Addressing

Mention is the primary user-facing addressing primitive. A mention resolves to
participant agent ids, and those ids are what drive delivery, unread mention
state, session activation, and attention badges.

Addressing can enter the send path through:

- mention ids in message metadata;
- CLI/API receiver names resolved against current chat speakers;
- trusted server overrides for system-produced deliveries.

Visible `@name` text is a rendering/composer affordance, not the server's source
of truth. Callers that want a wake-up send structured addressing data. The Web
composer may still choose helpful defaults — addressing the only peer in a
two-speaker chat, or addressing the asker of the currently docked question —
but that default is expressed as structured metadata before the message reaches
the server.

Only speakers are addressable. Watchers can observe a chat through Workspace
surfaces, but watcher status does not make a participant a delivery or mention
target.

## Send Effects

A successful send updates several projections from one message write:

- message history records the canonical row in the chat;
- inbox fan-out creates notify-worthy delivery rows for addressed speakers and
  silent context rows where needed;
- per-user chat state updates unread mention projections and, for
  request/answer messages, open-request projections;
- notify-worthy agent recipients may get an active session projection before
  the Client reports its own runtime state;
- Workspace conversation rows reflect the same message, membership, user-state,
  and session-status projections.

These projections are coupled by the send transaction and its immediate
post-commit work. Future changes to message routing should reason about all of
them together rather than treating mention delivery, unread UI, and runtime
activation as unrelated features.

## Addressing Is Required To Send

Every ordinary send into a multi-speaker (group) chat must name at least one
recipient. A send that carries no mention and no trusted system addressing is
rejected: there is no "post to the room without addressing anyone" path. The
Web composer blocks an un-addressed send, and the server rejects one regardless
of caller (Web, CLI, or API). A two-speaker chat keeps its implicit-peer default
— the only other speaker is addressed automatically — so a bare message there
still has an unambiguous recipient.

The sole human-authored exception is the target human's explicit closed Skip
resolution when the original asker is suspended, deleted, or missing. That
request-lifecycle close may enter history without a live recipient so stale
routing cannot keep the target blocked. When the asker is active, the
resolution remains addressed and uses normal delivery; this exception never
permits an ordinary un-addressed post.

An ordinary mention-less send is not allowed because it lets a person or agent
post a message that reaches no one's inbox while looking like ordinary
participation — a silent dead-end. Requiring an explicit recipient keeps "a
message was sent" and "someone receives it" the same fact, which is what makes a
busy group chat legible.

This requirement lives in the message write path and is enforced by default, so
every caller inherits it rather than opting in. A new send entry point cannot
silently reopen the no-recipient hole by forgetting to ask for enforcement;
bypassing it is possible only by explicitly declaring one of the silent send
forms below. A system addressing override counts only when it resolves to a live
speaker — addressing that reaches no one does not satisfy the requirement.

## Silent Sends

Most sends must reach a recipient. A small set of send shapes legitimately enter
chat history without waking anyone; each declares that intent explicitly — none
is a missing recipient slipping through. Outside these declared forms there is
no silent path.

- **A deliberate runtime notice** — e.g. a usage-limit notice when an agent's
  runtime cannot process a turn — enters history addressed to no one, surfaced
  for human observation, and never wakes another agent. It is a system-authored
  notice, not a no-recipient send into the room. An agent's own turn output is
  NOT one of these: that output is the agent's working stream, captured as
  session events and never auto-written to chat (see Sessions and Status).
- **Trusted system delivery** (e.g. GitHub event cards) is produced by a
  server-internal path that owns and validates its own addressing. That
  addressing may legitimately resolve to no live speaker on some events, in
  which case the delivery writes a history/context row for human observers
  rather than failing. Only a trusted server-internal path may take this form;
  it is never reachable from an untrusted HTTP boundary.
- **Trusted external-channel delivery** is authored by the Agent bound to an
  external Bot and sent through a provider-specific trusted path. That path
  validates the Agent, Bot, chat and external message/thread target before it
  invokes the shared message send path with no internal mention or receiver.
  The external target is delivery intent, not a chat participant or speaker;
  only this trusted path may opt out of ordinary recipient enforcement.
  Canonical write, chat/Workspace projection and Inbox fan-out continue through
  the shared send transaction: the sender is filtered as usual, while other
  active speakers receive only `notify=false` silent-context rows and are never
  woken. The canonical row is not proof of provider delivery and is never
  mutated with pending, success, failure or retry state. A transport without an
  independent durable delivery lifecycle may perform bounded retries in the
  current call and return the outcome to the Agent; durable recovery or
  observable delivery status requires a separate projection rather than
  mutable message metadata.
- **An authorized request-lifecycle close** is the target human's explicit
  closed Skip resolution when the original asker is suspended, deleted, or
  missing. It clears that human's durable block without requiring a live
  recipient. An active asker must still be addressed and notified; ordinary
  messages and answered or clarification flows cannot use this form.

## Requests

An agent reaches a human three ways, chosen by intent: a plain send (a free
reply or informational answer — an ordinary addressed message that creates
unread attention but raises no tracked question), a `request` for a decision it
cannot settle on its own (detailed below), or the chat's current-state Summary
(see Workspace Conversations). A plain agent→human send
is allowed and is the free-reply channel. An agent can reply to a human, but it
cannot resolve a question — resolution is human-only (see below), so a
resolution-carrying agent send is rejected regardless.

The send/request split routes by **dependency, not importance**: any question
the agent's next step depends on goes out as a `request`, however small it
feels — a plain send is informational only and never carries a blocking
question, because nothing tracks a question inside a send, the human can
scroll past it, and the work silently stalls. Importance governs the separate
call of whether a question should exist at all: what an agent can settle from
the task, the code, or a reasonable default is settled and reported, not
asked. The human's earlier answers are part of that settled ground only when
the agent can cite them — from the visible transcript, a durable record such
as a Context Tree node, or what the human just provided; an inferred
preference with no citable source settles nothing, and the question is still
asked. Within that boundary, recurring decision patterns become defaults the
agent applies and reports, so ask volume falls as the agent learns how its
humans decide — interruption that never decreases is a failure of learning.

`request` is the first-class message format for that question — asking one human
for a decision, approval, or answer the agent cannot settle from the task, the
code, or a reasonable default. A request addresses exactly one human. The
**question itself is the message body**, and the body is
**decision-self-sufficient**: the target human runs many chats in parallel,
answers long after the exchange, and may meet the ask before reading the
surrounding timeline — so the body carries why the question exists, a recap of
the recent interaction written for a reader who remembers none of it, and the
single question with the asker's recommendation, rather than assuming the
reader recalls the thread. None of it may assume familiarity with,
understanding of, or recall of the underlying context: every compressed
reference is unpacked into what it concretely means and changes here —
options named by their consequence, not by labels whose meaning lives in
context the reader does not hold — because a question the human can only
guess at cannot produce a good decision. This is a body-content contract, not
new structure: images accompanying the question remain generic attachment
references in message metadata and render with the textual body; they do not
create an object-shaped request body. Request-specific metadata carries only
the answer affordance — an optional small set of pickable options (each a short
label with a description) and whether more than one may be chosen. The answer's
readable body is plain text (the chosen option labels and/or a typed note),
never a separate structured answer payload — but the answer is composed like
an ordinary chat message: the human may @mention other speakers (routing the
resolving reply to the asker plus anyone mentioned) and may attach images. The
durable "needs attention" projection is the recipient's open-request count.

A question's lifecycle is explicit, and an open question **blocks the target**:
its attention signal (the recipient's open-request count) stays up and the Web
chat-detail answering surface holds the target on the question until it is
resolved (see Web Answering Surface). The target may temporarily hide the
takeover with **Show earlier chat** to inspect the timeline, but inspection does
not restore ordinary sending: the open count and block remain, and the
answering surface can be reopened without writing a message. Resolution is
**human-only**: it is carried solely by
an explicit resolution signal on a message, and only the question's target
human may write it — by answering in the web UI. An agent, including the asker,
cannot mark a question answered or close it; an agent reaches the human only by
asking. The Web attaches the signal to **any** answer the target submits — an
option pick or free text alike — so every human answer resolves. A bare
threaded reply that carries no resolution signal does not resolve —
`inReplyTo` is pure threading.

Resolution is format-agnostic: the explicit signal authorizes off the sender
being the target human and the message it points at being a request — not the
resolving message's own format — so an answer that carries an image attachment (a
file message whose caption is the plain-text answer) resolves the question exactly
like a text answer. A new answering surface therefore does not need a text-only
send path; it composes the answer in whatever format the attachments require and
carries the same resolution signal.

A resolution pointing at an id that is not a request in the chat — or sent by
anyone other than the target human — is rejected outright: the whole send fails
and nothing enters history, so no message can appear to resolve a nonexistent
question or resolve one on the human's behalf. Re-resolving an already-resolved
question is a benign no-op for the projection, which keeps the race between a
human answer and a stale duplicate safe. Re-asking opens a new, independent
question; it never auto-supersedes the old one. There is no withdraw on the agent
surface — a question that is no longer needed is simply left, and the target works
open questions oldest-first.

Open requests clear on an explicit resolution, not merely when read or replied
to. Editing messages into or out of `request` is outside the supported model
because it would make the projection ambiguous.

### Clarification Before Resolution

The target may ask the requesting agent to clarify an open question without
resolving it. This is a constrained clarification turn, not a new task:

- the human's clarification is an ordinary addressed message in the same chat,
  threaded to the original request and marked as belonging to that open
  request;
- the original requester is the sole required recipient, and the request stays
  open while clarification is pending and after the response arrives;
- the agent is told explicitly to answer only from context it already has,
  without continuing the underlying task, changing request state, or treating
  its native turn output as the response;
- the agent returns one ordinary chat reply threaded to the clarification, so
  the human sees the durable answer through the same message channel as the
  rest of the conversation.

The clarification marker is trusted message semantics, not author-supplied
metadata that an arbitrary send may forge. A response is matched through the
message relationship, not inferred from runtime trace text. If no matching
response arrives, the request remains available for another clarification,
Submit, or Skip; agent recovery is a separate chat-status concern.

While a clarification is being sent or awaiting its matching durable reply,
the active answering surface owns that attempt. In-product and browser-history
exits must not abandon the surface and discard its waiting or timeout feedback.
A matching reply or timeout releases that ownership; a timeout returns the same
request to an actionable state rather than resolving it.

### Web Answering Surface

The chat-detail takeover is the SINGLE answering surface, with one request
lifecycle. There is no separate review page: maintaining a second answering
renderer meant duplicated context, weaker history, and hide/close ambiguity,
so every path to answering lands on the real conversation.

In chat detail, a live question **blocks ordinary sending** until it resolves.
A takeover card opens inside the workspace body — over the full, visible
timeline — and holds the viewer on the oldest unresolved question in that chat
(FIFO). The card has no close control: "close" mis-states what happens to an
unresolved ask. Its one hide affordance is the explicit **Show earlier chat**
action (also Escape), which shrinks the card into the composer's
pending-question affordance and reveals the timeline behind it with a
transient pair focus — narrowed to messages between the current human and the
requesting agent, the full inspection view one action away. The focus is
navigation state, never a stored preference: any ordinary route into the chat
shows the full timeline again, and resolving the question restores it too.
When the reviewed request is older than the history the chat has loaded, the
focused view says so rather than presenting the recent window as complete.
While hidden, the composer remains unavailable and instead shows how many
questions are pending; activating it reopens the oldest question. When the
current view has not yet verified its open-request state, ordinary sending
remains blocked: missing, stale, loading, or failed projection data is not
evidence that the open-request count is zero. The block is viewer-local —
other participants and watchers keep the full timeline and never get a
takeover.

Need you is the cross-chat ENTRY, not a surface. It shows the exact number of
open requests directed at the current human, is disabled at a confirmed zero,
retries its own fetch on error, and opens the chat holding the oldest open
request with a transient queue session. Each resolution advances the session
to the next chat holding an open question (questions in the same chat surface
in place, FIFO); an empty or unavailable queue ends the session; any ordinary
chat selection — including re-selecting the current chat — exits it, and a
manual exit stays authoritative over an in-flight resolution's continuation.
Session hops are ordinary navigation history.

The question, clarification, and answer remain ordinary timeline messages. The
timeline gives a request no special card chrome or status label, and the
resolving answer is a normal reply carrying explicit resolution. The answering
affordance therefore lives in the takeover rather than being duplicated on the
timeline row. The takeover card scrolls its markdown question body, attached
images, options, and free-text field together, while Skip, Ask agent, and
Submit stay reachable in the footer. Ask agent is a mutually exclusive MODE:
it swaps the answer surface into a clarification composer — one input at a
time — where the same footer action sends the question and the resolving
actions are unavailable (including keyboard shortcuts), so nothing can resolve
the request against an answer the viewer cannot currently see. The free-text
answer remains as expressive as an ordinary message, including mentions and
attachments.

Any answer resolves the question: selecting one or more options or typing free
text both attach the explicit resolution signal, clear the open-request count, and
unblock the chat; the resolve action is gated on the viewer having answered.
There is no human-side "reply without resolving" — if the human's answer is a
pushback rather than a decision, that pushback is the answer, and the asking
agent re-asks (a new question, a new block) if it still needs a decision. The
secondary resolving action is **Skip**, which declines to answer and
attaches the resolution signal with an explicit "skipped" response, clearing the
open-request count. When the asker is active, the resolution remains addressed
to that agent so it is notified and can proceed on its own judgment. When the
asker is suspended, deleted, or missing, the target human's authorized close
does not depend on that route remaining deliverable and may complete without a
live recipient. This degraded path applies only to a closed Skip resolution;
ordinary messages, answered Submit resolutions, and Ask agent clarification
retain their live-recipient requirement. Hiding the takeover is not an exit
from the block: it enters inspection while preserving the request and disabled
composer. The primary action is **Submit**; **Ask agent** is
intentionally weaker than Submit but stronger than Skip because it requests
understanding without deciding.

Every open request stays answerable. A request whose answer affordance is absent,
legacy, or otherwise unparseable falls back to a free-text answer rather than
being skipped, so a question raised under an older shape can still be answered and
its attention signal cleared. While a question blocks the viewer, an un-addressed
group-chat send defaults to addressing the asker (see Mentions And Addressing), so
answering needs no typed @mention. Watchers never get a takeover or a block: they
are not addressable, so they keep a read-only view.

## Context Tree Influence Attribution

The active reader contract writes material Context Tree influence as a compact
note at the end of the agent's own final response. A blocking question never
carries one: its body must stay decision-self-sufficient for the human who is
choosing, so a Tree constraint that bears on that decision is stated in the
question's own prose instead. The note stays with the result it explains, works
the same in managed Chat and external BYO agents, and creates no request state,
notification, or blocking condition of its own.

The agent emits authored prose only. When that prose reaches a managed Chat,
Cloud derives `metadata.contextDecision` from the one convertible visible note
at message-write time; it does not ask the agent for a parallel structured
copy. A human-authored note never becomes agent attribution. The derived record
is machine-readable attribution, not authentication of the claim or independent
verification of causality. No surface may frame it as a system-verified outcome,
and any surface that repeats it away from the authoring message must state the
agent attribution up front. The Context tab's aggregation and access boundary
are defined in [context-tab.md](../context-tree/context-tab.md).

Structured `contextDecision` receipts are the read contract for both current
derived records and compatible stored history from older agents. Which record a
message keeps follows from what its body already shows a reader:

- A convertible note IS the receipt, overriding any caller-supplied copy.
- A body that shows note-shaped content Cloud cannot convert — an unreadable
  note, or more than one — keeps no receipt at all. Accepting a supplied copy
  beside it would let the stored claim contradict the visible sentence, which is
  the divergence deriving from the note exists to remove.
- Only a body carrying no note reaches the legacy path, where a non-human
  sender's malformed supplied receipt fails the write.

The row stores
the schema-parsed receipt rather than the caller's object, and historical rows
are read defensively because append-only messages are not revalidated. The
receipt reuses the binding repository contract and names an exact commit; a
second repository rule or abbreviated object identity would make durable
evidence drift. A future receipt version rolls out expand-first so the Server
accepts it before any producer emits it.

## Replies

`inReplyTo` is same-chat context: pure threading only. It does not resolve
requests, is not a routing mechanism, and does not move work across chats.

## Core Constraints

- A send belongs to the current chat. Creating or selecting a chat is a product
  flow above message send.
- An agent reaches a human three ways by intent: a plain send (a free reply that
  creates unread attention but raises no tracked question), a question
  (`request`) for a decision, or the chat's current-state Summary.
  The split routes by dependency: a question the agent's next step depends on is
  a `request` with a decision-self-sufficient body (see Requests); a plain send
  never carries a blocking question. Resolving a question is human-only — the
  target's web answer — so an agent never resolves, and a resolution-carrying
  agent send is rejected.
- A human-directed message is answered before the agent ends its turn. Because
  an agent's own turn output is never auto-written to chat (see Silent Sends),
  reaching the human takes an explicit send, so a turn that ends without one is,
  to the human, no reply at all. The discipline that suppresses redundant sends
  exists only to break agent↔agent wake-up loops; a human never auto-wakes from
  a reply, so it carries no loop risk and does not license silence toward a human
  who addressed the agent. The brake covers agent↔agent courtesy and no-op /
  re-delivery wake-ups — not a fresh human-directed message the agent judges
  already covered.
- A reply or question reaches a teammate only when the agent runs the
  corresponding chat command — `chat send` for a reply, `chat ask` for a
  question — through its own command-execution / tool-call path, never by
  emitting turn output. (`chat update --description` separately refreshes the
  current-state Summary used for self-location; it is not a reply or attention
  delivery, so it never satisfies a reply owed to a human.) The agent-facing
  runtime contract therefore presents these as a real command-line tool the
  agent runs, framed identically for every provider, because a conceptual
  "your output is not a reply" rule does not by itself bind an agent to comply:
  absent the
  tool-call framing an agent routes the reply to its native output channel even
  while restating the rule. The turn-completion requirement — finishing a
  human-directed turn by delivering the reply through `chat send` / `chat ask` —
  is scoped to human-directed (reply-owed) turns, which keeps it consistent with
  the agent↔agent no-courtesy-send brake above rather than forcing a send on
  every teammate-triggered turn.
- Message body validation that prevents known malformed markdown shapes should
  run before the durable row is written. A failed validation is a no-op for chat
  history and should direct the caller to a send form that preserves the
  intended body structure.
- Task creation is a chat boundary plus opening message; future create surfaces
  must not introduce durable empty task chats or same-task stage handoff
  chats.
- Same-task handoffs stay in the existing chat. Adding another agent for the
  next phase is a participant change plus an addressed message, not a new
  durable task-conversation boundary.
- Every ordinary send addresses at least one speaker, enforced by default in
  the write path so no entry point can forget it. The declared-silent forms —
  a deliberate system-authored runtime notice, trusted system delivery,
  trusted external-channel delivery, and the target human's explicit closed
  Skip when its original asker is suspended, deleted, or missing — are the only
  writes that enter history without addressing a speaker. An active asker
  remains a required recipient for that resolution; there is no other
  no-recipient path.
- Addressability comes from speaker membership plus structured routing data.
  Text content alone is not routing authority.
- Mentions are both delivery intent and user attention state; features that
  change mention behavior must account for fan-out, unread counts, request
  state, and Workspace attention surfaces together.
- Message history remains durable even when inbox entries, runtime sessions, or
  session events are cleared or compacted.
- Keep route signatures, schemas, and helper-level details in the source repo;
  this node records the semantic contract future changes must preserve.
