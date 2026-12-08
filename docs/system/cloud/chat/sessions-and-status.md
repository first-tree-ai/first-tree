---
title: "Sessions and Status"
description: "Per-(agent, chat) runtime sessions, session state projection, runtime freshness, reconcile, and live activity status."
soft_links:
  - /system/cloud/chat/messaging.md
  - /system/cloud/chat/inbox-delivery.md
  - /system/cloud/runtime/client-runtime.md
---

# Sessions and Status

## Decision

For chat collaboration, `(agent, chat)` is the runtime session boundary. The
Client runtime owns the in-memory handler/session, while the server stores a
current-state projection so Workspace and APIs can show whether an agent is
reachable, working, failed, or idle in a specific chat.

Landing campaign trial chats use the same message and session system with a
server-owned bounded-turn lifecycle. Ordinary user input may remain open while
the budget allows; request messages use the normal human-answer path. Confirmed
successful turns advance the budget before Inbox acknowledgement. Reaching the
turn cap or a trial failure makes the chat terminal and rejects later writes.
The canonical contract is [Trial Chat Lifecycle](../runtime/landing-campaign-trial-runtime.md#trial-chat-lifecycle).
State transitions must be guarded in the shared message service rather than
only in Web affordances, because agent-runtime and scoped outbox paths can also
write chat messages.

## Session State

`agent_chat_sessions` is a current-state cache, not an audit log. It records the
latest known state for one agent in one chat:

- `active` - the runtime has or is expected to have a live session;
- `suspended` - the runtime has paused local resources but can resume;
- `evicted` - the local session mapping was dropped or terminated;
- `errored` - the current chat session is in a failure state.

New notify-worthy messages may predictively mark the recipient's chat session
active after the message commit. That makes Workspace react immediately even
before the Client reports its own state. Client `session:state` frames remain
the self-healing authority once the runtime starts or resumes.

Eviction is not permanent history. A later message or runtime bind can recreate
an active projection for the same `(agent, chat)`.

## Runtime Freshness

Per-chat runtime state is separate from session state. `session:runtime` reports
whether a live active session is currently working, idle, or in runtime error,
and the server freshness-stamps that report. Stale runtime reports must not be
treated as proof that work is still in flight.

Agent-global runtime state is a compatibility aggregate for surfaces that ask
"is this agent doing anything anywhere." Chat rows and chat detail surfaces
should use the per-chat projection.

## Session Events

`session_events` are live activity traces: assistant text, assistant thinking,
tool calls, errors, turn boundaries, token usage, and Context Tree usage. They
describe the current or recent runtime turn. They are not durable chat history,
and they are cleared by operator/server termination/archive flows, not by every
local runtime eviction.

An agent's turn output is captured here as assistant-text events — the record of
what the agent said within a turn — not auto-written to chat. There is no
automatic final-text mirror: a human-visible reply is a deliberate `chat send`
or `chat ask` the agent issues itself. A long assistant message is split across
several assistant-text events so the captured text stays complete. Because these
traces clear on termination/archive, they are the troubleshooting record of a
turn, not durable chat history.

## Reconcile And Termination

On bind and periodic reconcile, the Client reports the chat sessions it still
holds locally. The server replies with stale chat ids that no longer have a
non-evicted server projection, and the Client treats them like termination for
local cleanup.

Operator Reset is a chat-scoped termination boundary for a suspended or
errored session. Active idle or working sessions must be paused first, and only
members who may manage the agent can invoke the boundary. Reset clears the
target session's live-activity traces and evicts its server projection while
preserving canonical chat history and every unrelated agent/chat session.

When the Client is connected, Reset success waits for the Client to confirm
provider teardown and durable removal of the saved resume mapping. Command
delivery or server-side eviction alone is not proof: the Client owns provider
context, and a mapping left on disk can restore discarded context after a
crash.

A provider generation quarantined after a 30-second manual-suspend timeout has
not confirmed teardown. Reset therefore returns `applied:false` with a concrete
restart-required reason; it does not wait for the lost callback or retry that
provider shutdown inside the same daemon. Ordinary new messages may still
recover through a fresh handler when no start/resume transition was unresolved
at the timeout. If such a transition was unresolved, provider admission stays
closed until restart. After daemon restart, the process-local quarantine is
gone, bind reset restores retained unACKed inbox work, and Reset may be retried
against the recovered state. This boundary prevents Reset from reporting
success merely because the old provider can no longer answer lifecycle calls.

Reset is a versioned, phase-separated lifecycle. Before delivering the
destructive command, the Server requires the current authorized Client route
and both peers to support the complete apply-and-disposition contract. A
disconnection, route or capability replacement, teardown failure, or
persistence failure that prevents the Client from completing local apply
leaves the prior mapping intact and Reset retryable.

Local apply is irreversible: the prior provider context is retired and the
fresh-start state is durable before the Client reports `applied:true`. The
Server revalidates route and capability when accepting that acknowledgement,
so an acknowledgement rejected or lost after local apply fails the Reset
request and remains retryable but cannot restore the discarded context. The
locally applied generation stays fenced until the original applying Client
receipts one terminal disposition. Durable Server eviction finalizes the
generation and is the only successful Reset outcome. If reactivation, route
refusal, or cleanup failure prevents eviction, the Server aborts the generation
before returning its error; abort releases the fence but cannot restore the
discarded provider context, so released work still starts fresh. Post-apply
disposition delivery and receipt are scoped to the applying Client identity
rather than the agent's current route or live capability, because re-gating an
irreversible apply could strand its parked work. A missing disposition or
receipt fails the request and leaves the generation retryable. After either
accepted disposition, the next admitted addressed work creates a fresh
provider session rather than resuming the discarded one.

Archive uses the same stop/drop relationship with the Client. Local LRU
eviction and reconcile cleanup may drop local runtime state, but they should
not be read as deleting server-side session events. None of these flows delete
chat history.

## Status Projection

Chat status surfaces combine four axes:

- reachability from agent presence and client binding;
- engagement from the per-chat session state;
- fresh per-chat runtime state for "working" or runtime error;
- latest session events for human-readable live activity.

`busyAgentIds` is the authority for a turn being in flight. `liveActivity`
explains what is happening; it should not be used as the authoritative busy
signal by itself.

A turn is in flight whenever the provider is producing for that chat, whoever
started it. Message delivery is one trigger among several — a provider also
re-invokes itself when work it launched finishes — so delivery bookkeeping
cannot stand in for turn liveness. Deriving "working" from delivery ownership
alone reports a busy agent as idle for the whole of any turn nobody sent a
message for.

`statusReason` is optional explanatory metadata over the derived status. It can
describe provider retry, provider-capacity waiting, or terminal provider
failure, but it must not participate in deriving reachability, engagement,
working, errored, or `busyAgentIds`. Retry/waiting reasons are not fatal by
themselves; terminal reasons carry their own severity for Web tone.

Provider-turn reasons are scoped to the turn that produced them and are cleared
by a newer turn boundary that closes that turn. Session start/resume reasons
are session-scoped and must not be cleared merely because a later turn event
exists.

## Constraints

- Predictive activation must not refresh agent presence heartbeats; presence is
  the Client's connection signal.
- Runtime reports apply only to active chat sessions.
- The composite per-chat status vocabulary is closed. A new reason an agent is
  in one of those states is expressed as descriptive metadata, not as an
  additional status value: the vocabulary is a cross-version wire contract
  parsed as a closed set, so an unrecognized value costs a reader the whole
  status payload rather than the one nuance it carries.
- A signal that is adequate for a conservative internal decision is not
  therefore adequate for a claim shown to a human, and promoting one without
  re-deriving what it means is how a status feature comes to state the opposite
  of its purpose. An over-broad signal that only defers cleanup is invisible;
  the same signal behind a user-visible label is a false statement about the
  agent, made continuously.
- Do not cache session events in the Web chat message cache.
- Session status is scoped to one agent in one chat. Product features that need
  "agent-wide" status must explicitly aggregate across chats.
- Trial-chat terminal and awaiting-user transitions must serialize against the
  chat's current metadata so concurrent agent writes cannot reopen a completed
  bounded trial.
