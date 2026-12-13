---
title: "Inbox Delivery"
description: "Message fan-out, notify versus silent context, WebSocket delivery, deferred ACK, and reconnect recovery."
soft_links:
  - /system/cloud/chat/messaging.md
  - /system/cloud/chat/sessions-and-status.md
  - /system/cloud/onboarding.md
  - /system/cloud/runtime/client-runtime.md
---

# Inbox Delivery

## Decision

Inbox is the agent delivery plane, not the chat history store. When a message is
written, the server creates durable inbox work items for eligible non-sender
speakers, marks only explicitly addressed recipients as notify-worthy, and
delivers those work items at least once to the Client runtime.

## Rationale

Pending inbox rows are the safest queue boundary because the server can keep
them ordered, durable, and cheap to recover. Delivered-but-unacked rows are a
distributed recovery obligation between the server and a specific Client socket,
so normal delivery should not turn more work into delivered debt than the
runtime can plausibly consume. A slow or stuck turn in one chat may fill that
chat's local delivery window, but it must not block the same agent's other
chats; the agent-wide cap remains only a high-water fuse for pathological
clients, bulk fan-out, or recovery storms.

## Fan-Out

Fan-out is derived from current speaker membership. Watchers can observe a chat
through Workspace projections, but they are not delivery targets and cannot be
woken by a message.

Inbox rows have two roles:

- `notify=true` rows wake the receiving agent and may start or resume a
  runtime session.
- `notify=false` rows are silent context. They preserve nearby conversation
  history for a later notified turn but do not wake the recipient on their own.

When a new speaker joins an existing chat, recent chat history is backfilled as
silent context so the first addressed turn can include useful prior context
without re-sending the whole conversation.

Task chat creation uses the same fan-out distinction for its opening message:
addressed initial speakers are notify-worthy, while context-only speakers start
with silent context and are not woken by membership alone.

## Delivery And ACK

The primary delivery path is WebSocket push from the server to the Client
runtime. HTTP inbox polling remains useful for debug, diagnostics, and simple
scripts, but it is not the normal runtime data plane.

Bound WebSocket connections also run a low-frequency pending backlog repair for
their routed agents. The repair is a delivery trigger for durable
`pending notify=true` inbox rows that missed the volatile PG NOTIFY hint; it
uses the same WS push claim path and delivery windows as normal backlog drains.

Normal WS push fairness is scoped to `(agent, chat)`: a chat has a small
delivered-but-unacked notify window, and a full chat-local window leaves later
work for that chat pending on the server. The agent-wide in-flight cap is a
high-water fuse, not the everyday scheduling limit. Backlog drains select across
eligible chats fairly while preserving inbox id order within each chat; global
inbox id order across different chats is not a delivery contract.

ACK is deferred until the agent handler's turn closes. A normal idle or slot
yield suspend after turn closure ACKs only the messages that entered that turn.
A manual operator suspend is also a resolution boundary, but only for the
contiguous prefix that had already entered provider processing: that prefix is
resolved and ACKed so the server does not redeliver work the operator explicitly
cancelled. Entered provider processing means the work has crossed from
Client-side staging into the provider turn's input; messages that merely reached
a handler-side queue, or any later tail that cannot be proven consumed, remain
unacked as recovery debt. A forced suspend of a session whose turn has NOT
committed (concurrency preemption) ACKs nothing: every in-flight entry stays
`delivered` as the durable redelivery handle for the interrupted turn. This
preserves at-least-once semantics across handler crashes and preemptions, and
prevents a pause from losing queued input that the provider never saw.

Client-side retry and batching paths preserve the same prefix boundary: a later
inbox row in the same chat is not committed ahead of an earlier accepted row
that has not entered the provider turn. When local state cannot prove the prefix
was consumed, the Client asks for recovery instead of ACKing a later tail, so
redelivery re-establishes order before visible work is committed.

Provider retry policy preserves this same custody boundary. Work that has not
been proven to enter provider processing remains retry/recovery debt rather
than being ACKed as consumed. Work that did enter provider processing and then
ends with deterministic or actionable capacity refusal, or with unsafe replay,
is settled only for the entered prefix; any later unentered tail remains
recovery debt. Recovery must not redeliver the same provider-entered,
user-visible turn merely because the failure was retryable before replay became
unsafe.

The Client deduplicates redeliveries locally and ACKs idempotently. Silent
context rows bundled into a notified delivery are not consumed by bundling
itself: they remain pending until the Client ACKs the notify-worthy entry whose
turn consumed them. The server's ACK-through operation then drains silent rows
in the same recipient inbox and chat up to the acknowledged delivery cursor.
This keeps redelivery reconstructable after recovery while still preventing
silent rows from accumulating after the corresponding notified turn is
committed. The serialized bundle is capped at
`INBOX_DELIVER_FRAME_MAX_BYTES` (the same bound the client applies as its
inbound `maxPayload`); when the trigger plus the full window would exceed it,
the oldest preceding rows are omitted from that frame — the trigger itself is
never trimmed — and ACK-through settles the omitted rows exactly like rows
beyond the entry cap. A trigger whose own serialized frame exceeds the bound
cannot be sent at all: the sender records a delivery attempt and the entry is
retried on every recovery cycle (bind reset, same-socket recover); after
`INBOX_DELIVER_MAX_ATTEMPTS` failed cycles the row reaches the terminal
`undeliverable` status — it stops being claimed and ACK-through skips it, so
the chat's cursor recovers instead of wedging on `prefix_gap`. The only
retryable statuses are `pending` and `delivered`; `undeliverable` is terminal
and is never reclaimed by raising the sender-side
`config.inbox.deliverFrameMaxBytes` — that setting is physically clamped to
the protocol constant, because `INBOX_DELIVER_FRAME_MAX_BYTES` is what the
receiver's `maxPayload` derives from and a one-sided raise would disconnect
clients and replay oversized frames forever. The message itself remains in
`messages` for history surfaces; delivering its content again is an explicit
management action — drop it, or shrink it via a new message that creates a
new inbox entry.

## Recovery

On `agent:bind`, the server resets still-delivered inbox rows for that agent
back to pending before draining. This bind reset is the crash-recovery
mechanism for delivered-but-unacked rows.

Bound-socket backlog repair is separate from delivered-row recovery: it drains
only pending notify-worthy rows for agents currently routed to that socket and
does not reset delivered rows. Delivered-but-unacked rows remain recovery debt
until bind reset or chat-scoped recovery moves them back to pending.

The Client can also request chat-scoped recovery on the same WebSocket — lazily
when new input arrives for a chat that has no healthy live handler, and
proactively when the Client itself interrupts a turn (concurrency preemption)
or discards a session with work still owed (LRU eviction), so an interrupted
quiet chat recovers without depending on future input. The server resets
delivered-but-unacked rows for that chat back to pending and redelivers only
that chat's backlog; other chats' pending rows must not consume that recovery
window. ACK and recovery operations are serialized with delivery operations for
the socket so a suspend ACK that arrives before a recovery request is resolved
before the reset runs.

Manual operator suspend does not proactively recover its deferred tail just to
make the pause rebound into a resume. Same-socket actions that would re-enter
provider work for that chat — new input, explicit resume, or retry — must notice
the recovery debt and request chat-scoped recovery before resuming provider
execution. Rebind and restart recover the same debt through the bind-reset path,
which moves still-delivered rows back to pending before backlog drain.

Reset-fenced custody is a narrower exception to ordinary same-socket recovery.
Before the Client truthfully applies Reset, unresolved provider teardown or
durable resume-state removal keeps an intervening delivered row parked; it must
not enter the provider, be ACKed, or repeatedly request recovery, and a failed
apply remains retryable without releasing the row. A truthful apply
irreversibly retires the prior provider context, so the fence then stays closed
until that exact Reset generation receives a receipted terminal disposition.
Durable Server eviction finalizes the generation; a post-apply branch that
cannot evict aborts it without restoring the retired context. Either accepted
disposition releases only that generation and requests at most one coalesced
recovery on the existing socket. A missing disposition leaves the row parked;
a missing receipt prevents Reset success and leaves the boundary retryable even
if the Client already released that generation idempotently. This preserves the
exact durable row without turning the admission fence into a recovery storm or
no-progress circuit.

Silent context is bounded by recency and count. Consumers must treat it as a
helpful context window, not as a complete transcript. The message table remains
the canonical chat history.

The optional first-chat orientation has one narrow exception: its stored
bootstrap context remains eligible beyond the ordinary recency window only when
bundled with the exact first human continuation addressed to the originally
selected agent. The bootstrap is represented to a current Web member by the
senderless Orientation rather than by an attributed message body. The
continuation may address additional participants, but exceptional bootstrap
replay remains exclusive to that original target; another participant cannot
consume or duplicate the handoff. Once the chat lifecycle records that
continuation, the bootstrap is excluded from later triggers, including silent
history backfilled to participants added afterward. This exception preserves
one deferred activation boundary; it does not turn Inbox into transcript replay.

Silent context windows are evaluated relative to the notify-worthy delivery
that is being assembled, not relative to wall-clock claim time. A recovered
delivery should therefore rebuild the same nearby context as the original
delivery attempt, subject to the same trigger-relative count and recency bounds.

## Constraints

- Delivery semantics follow explicit routing from [messaging.md](messaging.md).
  The inbox layer must not reinterpret message text to decide who is addressed.
- Runtime session activation is based on notify-worthy rows only. Silent context
  is history context, not a wake signal.
- Runtime delivery must not restore HTTP polling as a normal data plane.
  Missed-NOTIFY repair belongs on bound WebSocket sockets and must use the same
  fair backlog claim path as normal WS delivery.
- A single chat must not be able to consume the normal delivery window for all
  chats of the same agent. Per-chat fairness is the normal guardrail; any
  agent-level limit is a high-water fuse.
- Inbox row ids are delivery cursors. Product features that need conversation
  history, read state, or request lifecycle should project from messages and
  per-user chat state instead.
- ACK expansion for silent context is scoped to the same inbox, same chat, and
  current notify delivery cursor. It must not drain silent rows for other
  recipients, other chats, or later unconsumed context.
- Silent context rows do not consume per-chat in-flight delivery slots. They
  remain context attached to a notify-worthy trigger and are consumed only by
  ACK-through.
