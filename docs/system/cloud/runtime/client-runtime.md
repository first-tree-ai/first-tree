---
title: "Client Runtime (Agent Runtime)"
description: "Local agent sessions, provider execution, workspace authority, and Inbox consumption."
soft_links:
  - /system/cloud/runtime/runtime-auth.md
  - /system/cli/runtime/NODE.md
---

# Client Runtime (Agent Runtime)

The Client is Agent Hub's second subsystem — a local runtime that manages agent instances, sessions, and inbox consumption. It is the counterpart to the stateless Server: the Client holds state (LLM context, session lifecycle) in memory.

---

## Why a Separate Runtime

Server delivers messages to Inbox. But between "message arrives in Inbox" and "agent produces a response" lies significant logic: session routing, LLM context management, concurrency control, crash recovery. This logic cannot live on the Server (it's agent-specific, stateful, and tied to the local execution environment). It cannot live in each agent's code either (every agent would re-implement the same patterns). The Client Runtime centralizes this.

```
Server:   message delivery, fan-out, storage       (stateless, centralized)
Client:   session lifecycle, handler dispatch       (stateful, distributed)
```

---

## Session Model

**(Agent + Chat) = 1 Session.** Each agent maintains at most one Session per Chat. The Session holds full LLM context — not just conversation history, but tool calls, tool results, and reasoning state.

### Three States

| State | Description | Resources |
|-------|-------------|-----------|
| **Active** | Handler is running, processing messages | LLM process alive, memory allocated |
| **Suspended** | Idle timeout or preempted for concurrency | LLM process closed, session ID preserved on disk for resume |
| **Evicted** | Max sessions reached, LRU evicted | Session mapping retained for future resume recovery |

### Lifecycle

```
New message for Chat_X → no Session exists → create (active)
    → handler.start(message) → LLM processes → responds
    → idle timeout → handler.suspend() → (suspended)
    → new message for Chat_X → handler.resume(message) → (active)
    → max_sessions reached → LRU eviction → (evicted)
    → new message arrives → handler.resume(message, savedSessionId) → (active)
```

Suspend semantics split on why the runtime is stopping and whether the Client
can safely resolve the owned prefix. A suspend after the provider turn has
closed (idle timeout or slot yield) ACKs only the consumed prefix that entered
that turn. A manual operator suspend is an explicit cancellation boundary: the
Client settles provider-entered work, keeps the session suspended, and leaves
any still-unresolved tail as recovery debt that must be recovered before a later
resume or retry re-enters the provider. The manual suspend itself does not
immediately request recovery merely to undo the pause. A concurrency
preemption of a session whose turn has NOT committed is different and ACKs
nothing: the whole in-flight queue is cleared for recovery (the server rows stay
`delivered` as the durable redelivery handle) and the Client proactively
requests chat-scoped recovery, so the interrupted turn re-runs without waiting
for new inbound input on that chat. Unknown handler failure and client process
loss do not require the Client to write a special session state first: the
absence of a healthy live handler, or a local marker that in-flight tracking was
cleared without ACK, plus durable unacked inbox rows is enough for later input,
rebind, or restart to drive recovery.

Manual operator suspend has a bounded provider-settlement wait. If an
established handler does not return within 30 seconds, the Client permanently
quarantines that exact handler generation for the daemon lifetime. Late
callbacks, output, session adoption, ACK, and state changes from that generation
cannot affect the current chat, and daemon shutdown does not wait for the lost
callback. Before opening recovery, the Client preserves any terminal-provider
notice obligation and resolves only the contiguous prefix proven to have entered
provider processing; the unentered tail remains recovery debt. New input,
explicit resume, and retry recover that debt before installing a fresh handler,
so ordinary chat work can continue without treating unconfirmed provider
teardown as lifecycle convergence.

If the timeout occurs while a start or resume transition is still unfinished,
provider admission for that chat stays fail closed until the agent daemon
restarts. The Runtime does not transparently converge that unresolved provider
lifecycle in the same process. Restart clears the process-local quarantine, and
bind reset makes retained unACKed inbox work available for ordered recovery.

### Why Persist Sessions

Sessions are not destroyed after each response. Three reasons:

1. **Avoid redundant tool calls.** The agent read 5 files and ran 3 searches last turn. Destroying the session means redoing all of that.
2. **Prompt cache efficiency.** A persistent session's context prefix is stable (only appended at the tail), so LLM prompt cache hit rates are high. Rebuilding context invalidates the cache.
3. **Negligible idle cost.** A suspended session is just a file on disk. No GPU, no memory.

---

## Handler Architecture

Handlers are pluggable. The Runtime doesn't know what LLM or tool the agent uses — it manages the session lifecycle and delegates message processing to a Handler.

### Separation of Concerns

A Handler covers five lifecycle events: starting a new chat session, resuming a suspended one, injecting a message into an active session (streaming), suspending on idle, and shutting down on eviction. This separation lets the Runtime manage concurrency and session state without knowing anything about the underlying LLM.

Handlers are registered by type name (e.g., `"claude-code"`). Each Session gets its own Handler instance via a factory.

### Built-in: Claude Code Handler

The default handler spawns a Claude Code CLI process via the Agent SDK. Key behaviors:

- **Streaming input:** Uses `InputController` to inject messages into a running Claude session without restarting it.
- **Session resume:** Resumes from disk using the Claude session ID — full context restored.
- **Auto-retry:** On process crash, automatically retries by re-spawning the query with the same session ID to preserve LLM context.
- **Environment injection:** Passes First Tree context as environment variables: `FIRST_TREE_SERVER_URL`, `FIRST_TREE_CLIENT_ID`, `FIRST_TREE_AGENT_ID`, `FIRST_TREE_INBOX_ID`, and `FIRST_TREE_CHAT_ID`. Authentication still comes from the member access JWT managed by the SDK/CLI; the SDK adds `X-Agent-Id` when acting for an agent.

Like Codex, the native Claude engine is **external by default**: First Tree does not bundle it. The runtime resolves a system `claude` first — an explicit executable override, then `PATH`, then the well-known install dirs (`~/.local/bin`, `~/.claude/local`) the daemon's service `PATH` omits — and only falls back to the Agent SDK's bundled per-platform native binary when none resolves. Because that bundled binary is the last-resort fallback the runtime already prefers to step around, it is pruned at install time: only a **global** install removes the SDK's platform-specific `@anthropic-ai/claude-agent-sdk-{platform}` package; a non-global (local dependency) install intentionally keeps it, because there npm may hoist that package to a shared root where another dependency relies on it, so pruning could remove a binary First Tree does not solely own. The driver is footprint — the native binary adds ~210MB to every install — while the small `@anthropic-ai/claude-agent-sdk` TypeScript client (the API surface the handler imports) is always kept. The pruned binary is recoverable two ways: an operator-installed system `claude`, or an on-demand install the daemon runs (`daemon install-claude`, which runs `npm install -g @anthropic-ai/claude-code` then re-probes). Keeping the bundled engine stays available as an explicit opt-in for hosts that prefer execution-pinned stability over size. If neither a system nor a kept-bundled `claude` exists, the capability is reported as missing.

### Codex Handler

The Codex handler mirrors the Claude Code handler's shape on top of `@openai/codex-sdk`. The native Codex engine is **external by default**: First Tree does not bundle it. Only a **global** install prunes the SDK's platform-specific `@openai/codex-{platform}` binary; a non-global (local dependency) install intentionally keeps it, because there npm may hoist that package to a shared root where another dependency relies on it, so pruning could remove a binary First Tree does not solely own. The runtime resolves a user-installed `codex` on `PATH` through the SDK's binary override. The driver is footprint — the native binary adds ~230MB to every install, while the runtime can drive a system `codex` instead; the small `@openai/codex-sdk` TypeScript client (the API surface the handler imports) is always kept. The pruned binary is recoverable two ways: an operator-installed system `codex`, or an on-demand install the daemon runs (`daemon install-codex`, which runs `npm install -g @openai/codex` then re-probes). Keeping the bundled engine stays available as an explicit opt-in for hosts that prefer execution-pinned stability over size. If neither a system nor a kept-bundled `codex` exists, the capability is reported as missing and the session failure is permanent rather than retried as transient — but only a genuinely absent or cleanly-broken binary counts as missing; a resolved binary whose smoke check merely flakes is a transient failure (see *Provider Failure Policy*).

Authentication is separate from the execution binary. The TypeScript SDK does not own login/logout flows or write the Codex credential store; auth is provided by a runnable Codex CLI binary (`codex login`, or `CODEX_API_KEY` for ephemeral use) and detected from the local credential file / environment. Whichever `codex` backs execution — system, daemon-installed, or the opt-in bundle — also backs login, which is driven **in-product** by the daemon running the provider's official browser OAuth on the host, so a separately-installed, user-visible CLI is not required for setup — see [runtime-auth.md](runtime-auth.md).

The SDK's `Codex` / `Thread` API maps onto the same `AgentHandler` lifecycle: `startThread` for create, `runStreamed` for input, `resumeThread(threadId)` for resume, and an `AbortSignal` for shutdown (Codex Threads have no `close()` / `dispose()` — abort is the only termination mechanism). The two known SDK foot-guns are accommodated at the handler boundary: `env` overrides do not inherit `process.env`, and `resumeThread` does not inherit the first turn's `ThreadOptions`, so the handler re-supplies both on every resume.

Codex service tier is a provider-native, per-agent runtime setting. `default`
selects Standard, `fast` is the product-facing Fast request alias, and other
non-empty identifiers remain open for provider-advertised tiers. Every Codex
engine forwards the configured tier unchanged when it starts or resumes a
session. Standard leaves the provider's managed Fast capability policy
untouched; a non-default tier enables the provider capability required to
request it. Codex may report the canonical `priority` identifier after
accepting `fast`; those identifiers represent the same Fast selection and are
not a downgrade.

Compatibility remains provider-owned rather than encoded in a local
model/account matrix. For a configured non-default tier, if Codex reports that
the tier is unsupported, omits it from the effective session, or reports a
genuinely different tier, the Runtime terminates that delivery as a visible
configuration failure before accepting a response. Standard may legitimately
have no effective service tier when provider-managed Fast capability is
disabled. Provider-defined request-alias canonicalization is accepted without
rewriting the configured value. The Runtime never silently downgrades a
non-default turn to Standard. Recovery requires an explicit configuration
change or retry.

The session model, suspend/resume semantics, idle detection, and presence reporting are runtime-agnostic; only the per-runtime translation of "inject input" / "stream output" / "abort" lives in the handler.

### Cursor Handler

Cursor is an external, run-to-completion CLI provider. One immutable per-turn
payload governs its model, environment, and effective managed MCP set. The
Runtime atomically materializes only that managed set into private
agent-workspace configuration and authorizes each managed server through
provider-native, per-server approval. It neither invokes broad all-server
approval nor isolates or replaces the operator's global Cursor configuration,
so unrelated provider configuration and approval remain operator-owned.

All Cursor chats for an agent share the workspace projection. Projection
coordination must therefore combine the managed server set with the effective
approval-store scope. Equal projections may share live state and preserve
configured session concurrency; a different projection waits for active users
of the prior state to drain before activation. A different approval-store scope
must re-run targeted approval even when the server set is unchanged, while an
empty set must not be serialized on approval scope because no managed approval
occurs.

Managed MCP projection and approval are pre-provider work governed by the
shared *Provider Failure Policy*: retries are finite and limited to transient
failures; capability or configuration failures become actionable stop reasons;
and consuming a terminal failure still requires a durable chat notice before
ACK.

### Grok Build Handler

Grok Build is an external, run-to-completion ACP provider. Each provider turn
runs in a fresh supervised local process, while the provider-issued session
identity remains scoped to one agent and chat and is loaded explicitly on the
next turn. Input arriving during an active turn queues for the following turn.
Chats may share the agent workspace, but they never share a provider session or
live provider process. V1 execution is supported on macOS and Linux; Windows
stays fail closed until the Client owns the accepted Job Object containment
authority.

First Tree does not claim the ACP filesystem or terminal interfaces, so Grok
keeps those operations on its host-local backends. Managed MCP configuration is
delivered at the caller-scoped session boundary, Managed Skills use Grok's
provider-native discovery root, and neither path mutates the operator's global
provider configuration.

The effective model and reasoning effort are asserted after every new or
resumed session opens and before its prompt enters the provider. Resume restores
the provider's persisted selection, so command-line selection alone is not
sufficient. An explicit effort additionally requires confirmation of the
effective model-and-effort pair for the current assertion: model-only success
cannot authorize a prompt because Grok may accept the model while ignoring an
unsupported effort. If replay traffic leaves that confirmation ambiguous, or
the effective pair is missing or different, the turn fails closed before the
prompt. Removing an effort override preserves an explicitly configured model;
removing both selections resets the turn to the provider-advertised default. A
rejected or unconfirmed selection is a visible configuration failure and never
permission to continue under a stale or fallback model.

Resume must not re-emit historical output, tools, or usage as current activity.
The Runtime suppresses provider replay, rejects replay-marked or foreign-prompt
traffic, and never replaces a failed load with a fresh session. Settlement is
read only after the process and protocol connection close and queued events are
drained; success additionally requires a clean provider exit. Protocol-defined
completion outcomes preserve accumulated output, while cancellation, dirty
exit, capacity, and transport failures remain governed by the shared custody,
retry, replay-safety, and durable-notice policy.

Authentication remains provider-owned and host-local. First Tree drives Grok's
official browser login only after a chat exposes a credential failure and never
reads or relays the resulting token; see [runtime-auth.md](runtime-auth.md).

### OpenCode Handler

OpenCode is an external, run-to-completion CLI provider. Each provider turn
uses the same resolved OpenCode executable that the capability probe reports.
Execution is supported on macOS and Linux. A resolved Windows executable is
diagnostic evidence only until the Client owns the accepted pre-admission Job
Object authority; Windows must not advertise OpenCode as available or enter a
provider process through a stale or direct invocation.
New input is delivered through standard input and end-of-file rather than
command-line text, provider events are consumed from the structured event
stream, and the provider-issued session identifier is persisted and supplied
explicitly on resume. Input that arrives during an active turn is queued for
the next provider turn; OpenCode V1 does not claim mid-turn steering.
The runtime output contract, escaped Current Chat Context, and any briefing
re-read notice form a one-shot prefix on the next messageful standard-input
turn. Preparation or queued input cannot consume that prefix; an aborted or
replay-safe failed attempt restores it until delivery settles.

First Tree owns only a caller-scoped projection of the managed agent, model,
environment, permissions, and effective MCP set. That projection is passed
inline or through private runtime-owned state inside the agent workspace and
must not mutate the operator's global OpenCode configuration. A configured
provider-native model identifier is forwarded unchanged, while an empty value
delegates to OpenCode's local default. Every turn explicitly selects the
First Tree-managed OpenCode agent; a missing or rejected managed-agent
selection is a configuration failure, never permission to continue through
OpenCode's default-agent fallback.

Authentication remains provider-owned and host-local. OpenCode brokers
multiple upstream providers with different credential methods, so V1 does not
pretend they form one First Tree browser-OAuth flow. A credential failure
directs the operator to OpenCode's own authentication command or provider
setup, and First Tree neither reads nor relays the resulting credential. The
shared provider-failure, delivery settlement, replay-safety, suspend/resume,
and managed-skill contracts still apply to every OpenCode turn.

### Pi Handler

Pi is an external CLI provider driven through its provider-native RPC mode.
One long-lived supervised process owns each agent-and-chat session so provider
context, mid-turn steering, cancellation, and usage stay inside Pi while the
Client retains the shared delivery, settlement, and process-drain contracts.
Execution is supported on macOS and Linux; Windows remains fail closed until
the Client owns the accepted pre-admission Job Object authority.

First Tree selects Pi's native coding tools and projects Managed Skills into
Pi's caller-owned workspace discovery root, but it does not mutate the
operator's global Pi configuration. Pi V1 rejects a non-empty managed MCP set
before provider entry because Pi has no accepted caller-scoped MCP projection.
An empty model selection delegates to Pi's persisted or local default, and Pi
continues to own its model catalog and native helper acquisition. An explicit
operator offline setting remains authoritative rather than being imposed by
First Tree.

Authentication remains provider-owned and host-local. A credential failure
points the operator to Pi's official login/setup path; First Tree neither
offers an in-product Pi login nor reads or relays Pi credentials. The shared
provider-failure, durable-notice, replay-safety, suspend/resume, and managed-
skill contracts apply to every Pi turn.

### Kimi Code Handler

Kimi is a bundled runtime provider driven through its direct SDK rather than an
ACP bridge or a required external engine. The direct integration gives First
Tree ownership of the session lifecycle, streamed turns, cancellation, usage,
and resource boundaries required by the shared handler contract. Input that
arrives during an active Kimi turn is queued and becomes the next provider
prompt; Kimi V1 does not expose mid-turn steering through First Tree.

Authentication remains provider-owned and host-local. First Tree neither reads
nor relays the credential, and a missing credential sends the operator to the
official Kimi login outside First Tree because the provider's available login
flow does not satisfy the browser-redirect-only in-product auth decision in
[runtime-auth.md](runtime-auth.md). Bundled execution and external provider
authentication are intentionally separate: running an agent needs no external
Kimi engine, while establishing the credential remains the provider's job.

Kimi follows the same broad local permission posture, normalized delivery
contract, suspend/resume model, finite retry budget, replay-safety boundary, and
failure recovery policy as the other built-in providers. The implementation may
translate those invariants through provider-specific APIs, but it must not
acknowledge unresolved input, replay work after an unsafe effect, or leak live
provider resources when a session transition fails.

Kimi V1 has no First Tree reasoning-effort control and is not available to
landing-campaign trial agents. First Tree-managed MCP servers reach both new
and resumed Kimi sessions as caller-scoped runtime configuration rather than an
operator-global provider mutation.

### Claude Code TUI Handler

`claude-code-tui` is the same Claude Code engine driven through the real
interactive `claude` CLI inside tmux panes instead of the Agent SDK. Auth is
shared with the SDK path, but the host requirements are stricter: detection
requires a real on-disk `claude` executable (the SDK's bundled binary does not
satisfy the tmux runtime) plus `tmux` on `PATH`, and reports the provider as
`missing` otherwise.

The interactive pane is a lifecycle and control surface, not the authoritative
output stream. Pane state determines whether the provider is ready, working, or
idle; assistant text and tool activity come from Claude's structured session
transcript. Terminal rendering must not become the chat-output contract because
it is lossy, cosmetic, and can change independently of the provider event
stream.

Input injection must preserve one inbound message as one turn even when it
contains multiple lines or shell metacharacters. It must also leave no message
content behind in the shared tmux server after delivery or failure. Any tmux
driver therefore needs bracketed-paste-equivalent turn boundaries and
failure-safe buffer cleanup; deleting only the pane or session is not a
confidentiality boundary.

tmux session ownership and orphan cleanup are scoped by the owning client id,
so concurrent clients on one machine never sweep or adopt each other's
sessions. The TUI is unattended, so interactive provider tools that require a
human to navigate the pane are disabled before the provider starts rather than
allowed to block a turn.

A timeout or concurrency preemption is not a confirmed provider completion.
Partial transcript output is not forwarded, and uncommitted work remains
unacknowledged so recovery or redelivery can produce the settled answer. A
manual operator suspend is a distinct cancellation boundary: the runtime may
settle and ACK only the contiguous prefix proven to have entered provider
processing, while queued or otherwise unproven tail work remains recovery debt.
A clean provider close follows the shared settlement contract and may consume
the turn even when forwarding the already-settled answer fails, avoiding
redelivery storms.

Custom handlers can be implemented for other LLMs or execution models by conforming to the `AgentHandler` interface.

### Provider Drain For Local Client Switch

Local client switching is allowed to move root runtime state only after the
old runtime is proven unable to write that state. The child-process registry is
not that authority by itself: it covers subprocesses First Tree explicitly
spawns or adopts, but SDK-managed provider engines may have their own process
ownership and descendants.

The accepted drain authority is an OS-attributed containment proof whose scope
is fixed before provider work can spawn. A platform is supported only when the
Client implements its accepted authority:

- On Linux and macOS, that authority is a whole same-user process-table
  observation scoped by the First Tree environment envelope, not merely a walk
  from a still-live provider root. Provider processes inherit the local client,
  agent, and chat markers, so a marked descendant that detaches or is
  reparented remains in scope. Two clean observations at least 500 ms apart
  must prove that neither a marked external provider nor any marked descendant
  owned by the old local client remains live.
- Windows support requires each local Client daemon to own one named Job Object
  scoped to that Client and installation boundary. The daemon must admit
  itself before agent or provider startup, make every provider descendant
  inherit membership without breakaway, and enable kill-on-close. Before
  stopping the daemon, the switch must open its own handle to that exact Job;
  it then terminates the unit and enumerates members by PID plus creation time
  until the same Job reports empty twice at least 500 ms apart. A provider root
  exiting while a descendant remains does not remove that descendant from the
  Job or from the drain. Late Job admission, a per-turn or child-process
  registry, a different Job between observations, or a PID without
  creation-time identity is not sufficient authority. Until this
  client-wide supervisor exists, Windows external-provider execution and any
  switch that needs that proof stay fail closed.
- A direct SDK lifecycle that lives entirely inside the Client process uses the
  stopped daemon runtime marker as its containment boundary.

If the selected platform authority cannot be created, queried, attributed,
terminated, or observed empty, the switch stays blocked. The runtime may
continue using softer subprocess probes as scheduling hints, but those hints
do not authorize root-state movement.

### Provider Failure Policy

Provider/session failures share one runtime failure policy for classification,
retry budget, replay-safety, and user-facing status payloads. The policy is
shared by session start/resume and provider-turn paths so transport, capacity,
credential, capability, configuration, deterministic-input, and unknown
failures do not drift by handler.

The Runtime still owns session lifecycle and scheduling, while handlers still
own provider-specific mechanics such as respawning a query, resuming a thread,
replaying pre-visible input, or aborting a stream. Session start/resume retry
may enter a visible waiting state and release provider execution;
provider-turn retry remains a short foreground operation inside the handler.

A provider turn's recoverability and replay safety are separate inputs to its
retry decision. Known transient provider-capacity and transport failures remain
retryable after user-visible output or tool effects, allowing resumed agent
execution to reconcile work that already completed. Unknown failures still
require known-safe replay; unknown custody or replay safety stops automatic
retry. Credential, capability, configuration, deterministic-input, long-wait
capacity, and retry-exhausted failures become explicit waiting or terminal
reasons instead of unbounded hidden retries.

Terminal or user-actionable provider failures also have a durable chat-history
contract. When a handler emits a structured provider-retry event that represents
a terminal or retry-exhausted provider failure for a consumed delivery, the
Client Runtime must post the corresponding runtime notice to chat before ACKing
the consumed inbox work. The notice is the durable user-visible evidence; the
session event and status reason are live traces only and are not sufficient
evidence for a consumed terminal delivery.

If posting that notice fails, the Client leaves the delivery on a retry/recovery
path instead of acknowledging it. Pending notice state is scoped to the current
consuming settlement and is cleared on non-consuming retry or recovery paths, so
a failure observed while replay is still safe cannot be reused as evidence for a
later delivery.

A failure is classified by what can recover it, not by where it surfaced. A
transient host condition — a spawn or launch timeout, a cold-start or
version-manager-shim delay, a backend request timeout (including an
`AbortSignal.timeout` abort) — is transient and retried, even when it occurs
while resolving or smoke-checking a runtime binary at session bring-up; it must
never escalate to a permanent capability or credential reason. The
needs-operator reasons (missing or unsupported binary, unauthorized,
configuration mismatch) are reserved for a genuinely absent, incompatible,
broken, or unauthorized runtime. In particular, a binary the runtime already
resolved on the host is **present**: if only its launch/`--version` smoke check
flakes, the bring-up is rescheduled, not failed as missing — otherwise a
momentarily busy host masquerades as an uninstalled provider and terminates the
session with no retry. Failure to resolve is the missing case. A resolved binary
that deterministically proves broken or incompatible is also a needs-operator
capability failure, but a provider may identify it as unsupported rather than
falsely calling it missing. Neither deterministic case is retried.

### Provider-Native Configuration Compatibility

First Tree defines which provider-native configuration values it exposes based
on its product and runtime safety posture. Once an exposed value is configured,
the Runtime forwards it unchanged and does not preflight its model or account
compatibility against a locally maintained matrix. That compatibility remains
provider-owned: a rejection follows the *Provider Failure Policy* as an
explicit user-actionable failure, without silent downgrade or automatic
fallback. Recovery requires an explicit configuration change or retry.

Effective managed MCP configuration follows the same provider-native forwarding
rule across built-in headless runtimes. The Runtime uses the narrowest supported
boundary: caller-scoped session configuration when the provider SDK supports it,
or private runtime-owned configuration inside the agent workspace when an
external CLI requires a file. It does not mutate the operator's global provider
configuration. An empty effective managed set must omit or clear only the
runtime-owned projection so unrelated provider-native configuration continues
to apply.

### Sandbox & Safety Posture

Built-in runtimes ship with their host-level sandbox effectively disabled, and the safety wall lives in the agent layer (judgment + NHA) rather than in the runtime's permission profile.

- **Amp:** broad local execution without an additional First Tree host sandbox;
  the Client still owns the platform process-supervision gate.
- **Claude Code:** `permissionMode: "bypassPermissions"` + `allowDangerouslySkipPermissions: true`.
- **Codex:** `sandboxMode: "danger-full-access"` + `approvalPolicy: "never"`. The earlier `"workspace-write"` default blocked legitimate host access the agent needs (notably `~/.docker/run/docker.sock`, and writes to predeclared source repos that materialize above the codex working directory).
- **Kimi Code:** broad local execution permissions without an additional First Tree sandbox.
- **Grok Build:** broad local execution through Grok's own filesystem and
  terminal backends; First Tree does not advertise reverse proxy ownership for
  those operations or add a second host sandbox.
- **OpenCode:** the caller-scoped managed agent grants its local edit, shell,
  web, and task tools; this permission posture does not bypass the platform
  process-supervision gate.
- **Pi:** broad local execution through Pi's native coding tools without an
  additional First Tree host sandbox; the same platform supervision gate still
  applies.

This is a deliberate "thin system + thick agent judgment" posture: a static profile cannot tell `rm` of a scratch file from `rm -rf` of an unowned path, while the agent can — and is expected to raise a Need-Human-Attention (NHA) request before any irreversible host operation (destructive `rm`, `git push --force`, destructive `docker` / `kubectl` / DB commands, deploys). The `attention` skill's *Endorse* lens names "irreversible, externally visible, or risky" as the NHA trigger. NHA gating itself currently lives in the agent's `attention` skill + per-agent prompt, not in the unified briefing — a briefing-level NHA block is still pending redesign. (The briefing — `<workspace>/AGENTS.md`, materialised by `packages/client/src/runtime/agent-briefing.ts` and read by both Claude Code and Codex via the `CLAUDE.md` symlink — does carry the runtime comms invariants: final-text contract and silent-turn protocol, in its `# Working in First Tree` intro.)

Landing campaign trial agents are the narrow exception to this
default posture. A trial agent is marked on the agent/chat metadata, not by
client id, and runs under a hosted-trial permissions profile because it is a
service-managed hosted runtime rather than a user's own local computer. That
exception is captured in [landing-campaign-trial-runtime.md](landing-campaign-trial-runtime.md);
ordinary Codex / Claude Code agents, including non-trial agents on the same
official client, keep the broad local runtime posture described above.

Outside such product-scoped hosted trial paths, adding a new runtime should
not reintroduce a host sandbox layer as the answer to a safety concern. The
answer is either (a) sharpening the agent prompt / skill triggers, or (b)
extending NHA gating coverage. The runtime's job is execution, not policy.

---

## Runtime Provider

An agent is pinned to a single **runtime provider** at any moment. The current enum is `"amp" | "claude-code" | "claude-code-tui" | "codex" | "cursor" | "grok" | "kimi-code" | "opencode" | "pi"`; future providers extend it without database schema changes.

| Field | Authority | Used For |
|---|---|---|
| `agents.runtime_provider` (DB) | **Configured authority** — what the operator chose for this agent | Bind-time validation; configuration UI surface |
| `agent_presence.runtime_type` (DB) | **Runtime authority** — what the client actually launched | Health signal; mismatch is rejected at bind |
| `agent.yaml::runtime` (local) | Local mirror | Spawning the right handler factory at agent boot |
| `clients.metadata.capabilities` (DB JSONB) | Per-client runtime catalog | Constrains which providers an agent on this client may use |

Foreign keys, CHECK constraints, and triggers are intentionally not added — the *Integrity in service layer* convention means every cross-field invariant lives in the service code.

### Capabilities Probe

Runtime-provider capabilities are **install-and-execution-support only**: the
per-provider probe reports whether the required artifact is present and the
Client has the platform authority needed to admit that provider process. It
does not judge credentials or provider reachability. The daemon's launch path
is connection-first — it registers the Client WebSocket without waiting on a
provider scan, then a background refresher detects each provider and uploads
the snapshot. Detection never launches a provider, so it is cheap; it only
ever delays capability convergence, never client connection or agent binding.
A row is one of three states:

1. **`ok` (available)** — the required runtime artifact is present and the
   Client supports its execution boundary on this platform: a resolved on-disk
   `amp` / `claude` / `codex` / `cursor-agent` / `grok` / `opencode` / `pi` (env override / `PATH` /
   well-known install dirs), an SDK-bundled native binary while a provider still
   ships one, or the bundled Kimi SDK engine. No provider is launched.
2. **`missing`** — no spawnable artifact found; the `error` reason lists what was checked.
3. **`error`** — detection failed or the artifact exists but the Client lacks
   the platform execution authority required to offer it.

The probe MUST look for the SAME binary the runtime spawns (codex on the SDK's own `resolveNativePackage` contract: the modern bundled vendor binary only with its package marker present, else a validated system `codex` on `PATH`), so the row keeps representing the runtime — the probe's existence check is a strict subset of the handler's own spawn-time resolution. Each entry carries:

```
state:        "ok" | "missing" | "error"   (ok = available for selection)
available:    derived from state plus the provider's platform execution gate
sdkVersion:   string?  (only when cheaply known without launching; usually absent)
runtimeSource: "bundled" | "path"  (which artifact backs the runtime)
runtimePath:  string?  (set when runtimeSource === "path")
latencyMs:    number
error:        string?  (the resolver's reason, for a non-ok state)
detectedAt:   ISO8601
pendingAuth / lastAuthError:  in-flight / terminal markers for an in-product login (see runtime-auth.md)
```

The capability map is a **client↔server wire contract that versions independently** — a daemon may upgrade before or after the server — so a change to the entry shape must stay backward- AND forward-compatible across a rolling upgrade, or a mixed-version window breaks both ways (the whole snapshot is validated together, so one rejected entry drops a client's entire map and the operator sees "no runtime ready"). Shape changes therefore follow **expand-then-contract**: the new schema accepts the old shape (a legacy `unauthenticated` state is coerced to `ok`) AND the new daemon keeps emitting the fields an older server still requires (the deprecated `authenticated` / `authMethod`), so neither direction 400s; the actual removal of the deprecated fields/values is a separate later step taken only once the minimum supported daemon and server have both shipped the new shape. Do not hard-break this contract in a single release.

Detection deliberately does **not** judge authentication or provider
reachability. The probe answers "can an operator bind an agent to this
provider?" from the artifact plus the Client's platform execution authority;
whether the provider is *logged in* or *reachable* is a separate run-time
question (a credential valid at probe time can be revoked an hour later), so
proving it at detection time is both fragile and costly. The prior design ran
a mandatory auth precheck plus a real one-turn session smoke and let only the
smoke mint `ok` — making `ok` mean "a session would actually start" — but that
smoke was the dominant source of **false negatives** (a working proxy /
third-party-gateway credential the precheck did not recognise, or a transient
provider hiccup downgrading a healthy install) and of **token + latency cost**
on every probe and re-probe. So a logged-out or unreachable provider is no
longer caught at detection; it is discovered when a session actually runs and
fails, then surfaced in chat. Browser-OAuth providers, including Grok, carry a
First Tree "log in" action, while external-auth Amp, Kimi, OpenCode, and Pi carry
provider-owned recovery guidance and never enter `pendingAuth` — see
[runtime-auth.md](runtime-auth.md).
Keeping detection resolve-only also removes the prior split between the
capability probe, the handler's spawn-time resolution, and a separate `doctor`
check, and with it the daemon-vs-interactive-shell `PATH` divergence that made
those paths disagree about the same machine.

OpenCode makes the platform gate explicit. On Windows, a resolved executable
and version remain diagnostic facts, but the capability is `error` /
`available=false` until the client-wide pre-admission Job Object supervisor
exists. Server agent creation and runtime switching, plus Web provider
selection, must honor that unavailable state. A direct or stale invocation
must fail before spawning instead of bypassing capability admission.

Amp follows the same V1 platform gate: macOS and Linux may advertise a resolved
`amp` executable, while Windows reports it unavailable and refuses every launch
entry point before a process starts until the client-wide pre-admission Job
Object supervisor exists.

Grok has the same fail-closed availability posture in V1: a Windows host
reports the provider unavailable and every launch entry point refuses before a
process starts. A present but incompatible Grok binary is likewise an explicit
unsupported capability, not a missing artifact or a transient retry.

Pi follows the same V1 platform gate: macOS and Linux may advertise a resolved
executable, while Windows reports it unavailable and refuses every launch
entry point before a process starts. Pi authentication and provider
reachability remain runtime-turn concerns rather than capability-probe inputs.

The capability refresher collects every probe's entry and PATCHes `PATCH /api/v1/clients/:clientId/capabilities`, which writes `clients.metadata.capabilities` after verifying the caller's JWT owns the client. Because detection is cheap there is no smoke to amortise: startup, WS reconnect, and a connected background poll each simply re-detect. The connected poll is what makes an install-while-connected usable within bounded time — a provider installed against a long-lived connection would otherwise stay invisible (web "no runtime ready") until a restart or manual probe. It is self-limiting — it starts soon after a non-`ok` provider is seen, backs off to a few-minute ceiling, re-detects only the non-`ok` providers, uploads only a changed snapshot, and stops once every provider is `ok` — with a single in-flight guard against concurrent refreshes. A manual `daemon probe` forces an immediate re-detect + upload. Probe exceptions never block startup; they surface as `state = "error"`.

Stale capabilities are intentionally kept readable while the client is offline. The UI annotates them ("last reported X ago") so the operator can still see which provider a disconnected machine was advertising before it dropped.

### Agent–Client–Provider Invariants

Four invariants the service layer enforces:

1. One client can host many runtime providers simultaneously.
2. One agent is pinned to exactly one client and one provider at any moment.
3. The agent's `runtime_provider` must be a key of the client's `metadata.capabilities` map (force-overridable for diagnostic flows).
4. An agent's provider and client are chosen at creation, or at the one-shot first bind (`NULL → ID`) that claims an unbound agent, and change afterward only through the explicit **runtime-switch flow**. No path hands a running agent between clients: a switch suspends the agent and detaches the old route before the target activates.

### Runtime Route Switching

An agent's `client_id` and `runtime_provider` are set at creation, or at the one-shot first bind (`NULL → ID`) that claims an unbound agent, and change afterward only through the dedicated runtime-switch flow. A switch is a claimed, two-phase move of the Cloud-authorized route: the agent is suspended with the switch recorded as a claim; the route commits to the target client and provider; the old client's runtime session is revoked and force-disconnected and the agent's sessions are archived; finally the agent is reactivated on the target. Only one switch may be in progress per agent, and while the claim persists ordinary lifecycle, runtime/config, and resource edits on the agent are rejected. The target client must be claimed by the agent manager's own user, must not be retired, must support the target provider, and must run a daemon version new enough for runtime switching (the service enforces a minimum client version and rejects older daemons).

Recovery is phase-specific, and that split is the safety mechanism against two usable routes or resurrected session state. A failure before the route commits recovers by aborting: the claim is cleared and the agent returns to its prior route with sessions untouched. A failure after the route commits recovers only forward: old-route revocation and session archival are completed and the agent is reactivated on the target. A committed move is never rolled back, and a stuck switch is finished through explicit recovery, not retried as a new switch.

The switch is user-visibly destructive at the runtime layer, and the API requires the caller to confirm that explicitly — a required product-level acknowledgment of session interruption and possible local-runtime state loss, not a bypassable safety flag; server preconditions still run. Active runtime sessions are interrupted and archived — their live activity trace ends with them — and archived sessions are not replayed on the new route. Inbound messages are a separate loss boundary: while the switch claim keeps the agent suspended, routing a message to it is rejected outright rather than queued, so nothing addressed to the agent during the window is delivered later or replayed after the switch or its recovery. Host-local state does not move with the agent: local workspaces, unpushed changes, provider login state, and adjacent local files stay on the old computer, and provider or OS commands already running there may outlive the revoked Cloud route — revocation removes authorization, not host processes. An offline target simply begins running the agent when it next connects. The uniqueness guarantee is therefore scoped to Cloud authorization — there is never a concurrent authorized route — while host-level cleanup remains the operator's concern.

Keeping agent identity stable across a move is the design point: the switch preserves the agent's Cloud identity while forbidding the cross-instance live-slot hand-off — a replaced slot's authorization is fully revoked, never hot-swapped while running. The capability checks that gate provider/client selection run at creation, first bind, and again at each switch; between switches the binding remains a fixed fact, not a runtime toggle. Bind authority and route-uniqueness semantics live in [agent runtime binding](../agents/runtime-binding.md).

### Provider/Local-Mirror Convergence

`agents.runtime_provider` is the configured authority; `agent.yaml::runtime` is only a local mirror. The authoritative value changes only through the runtime-switch flow, which re-pushes a pin, so these client-side mechanisms keep a running daemon and its local mirror **convergent with that authority** — applying it on the initial pin or a committed switch and self-healing local drift:

1. **Apply on `agent:pinned`.** Every pin push carries the authoritative provider. A daemon compares it against the local mirror / live slot; on a difference it rewrites `agent.yaml` (preserving other local fields) and (re)builds the slot with the matching handler factory. An agent whose provider has no handler in the local build is skipped with an explicit upgrade warning while the authoritative value is still persisted.
2. **Startup reconcile.** Before the agents loop spawns, the daemon pulls the authoritative provider for every owned agent and rewrites any local `agent.yaml` that disagrees. Best-effort: a transient server failure falls through to mechanism 3.
3. **Bind-reject self-repair.** At `agent:bind` the frame carries the actually-launched `runtimeType`; the server cross-checks it against `agents.runtime_provider` and rejects with `runtime_provider_mismatch` on disagreement. The client treats that rejection as repairable rather than fatal: it re-fetches the authoritative provider from the member-scoped pinned-agents API and re-applies, throttled per agent so a non-convergent repair cannot loop — consistent with the runtime's broader self-heal posture.

Long-term agreement between `agent_presence.runtime_type` and `agents.runtime_provider` is the steady-state health signal.

### Agent-Config Payload Discriminator

`agent_configs.payload` is a JSONB column shared across providers. The Zod schema is a `discriminatedUnion("kind", …)` of per-provider variants (Claude variant: prompt / model / mcpServers / env / gitRepos; Codex variant: same superset). A `z.preprocess` wrapper backfills `kind = "claude-code"` on legacy rows that lack the field; subsequent writes always emit `kind`, so the column naturally completes itself without an explicit migration. The config service re-stamps `kind` from `agents.runtime_provider` on every write, so a payload can never land with a disagreeing discriminator; bind-time validation keys off the column, not the payload.

---

## Multi-Agent Scheduling

One Client process manages multiple agents. The architecture is layered:

```
AgentRuntime
  └── ClientConnection (one WebSocket, shared)
        ├── AgentSlot A (runtime: claude-code)
        │     └── Session Runtime (lifecycle orchestration)
        │           ├── State authorities (one writer per family)
        │           └── AgentHandler (one per chat session)
        └── AgentSlot B (runtime: codex)
              └── Session Runtime (lifecycle orchestration)
                    ├── State authorities (one writer per family)
                    └── AgentHandler
```

Within each slot, mutable session state is divided into four authority families:
route/teardown, Reset/replay, retry/admission/slot, and
projection/persistence. Each family has exactly one writer. The session
composition layer sequences intent-level lifecycle transitions; it must not
initialize or mutate authority-owned state directly, nor expose live mutable
storage or a generic writer capability to its host.

This boundary keeps lifecycle, delivery ACK/recovery, and generation/fencing
decisions coherent. A second write path or escaped mutator can bypass a coupled
transition, allowing one ledger or projection to advance while another remains
stale, so single-writer custody is a correctness constraint rather than a
convention.

Each agent slot has its own:
- **Agent identity selector** — the agent UUID/inbox/chat runtime context; all slots share the Client's member JWT over one WebSocket, and bind per agent with `agent:bind`.
- **Runtime type** — each agent declares its runtime (claude-code / claude-code-tui / codex / custom) at bind time
- **Concurrency limit** — max simultaneous active sessions
- **Handler type** — which HandlerFactory to use
- **Working directory** — isolated execution context
- **Context Tree binding** — resolved after the slot binds to the Hub, using the agent's own organization rather than the operator user's primary/default organization

`agent.yaml` is a local alias/config file for the slot (agent id, runtime, and local setup). It does not carry a bearer token; the unified-user-token model retired per-agent auth secrets.

The `concurrency` and `max_sessions` limits default to an effectively-unbounded 99: hitting a limit interrupts or queues real work, so the limits are resource guardrails an operator opts into by lowering them, not everyday scheduling. Steady-state active provider processes are bounded by the idle reaper (`idle_timeout`), not by `concurrency`.

When concurrency IS exhausted, the victim is the least-recently-active **idle** session first (its turn has closed; suspending it loses nothing). A working session is preempted only as a last resort, only for fresh external input, and with abort semantics: its in-flight entries are not ACKed and a proactive chat-scoped recovery re-runs the interrupted turn. Recovery-resume traffic never preempts a working session — it queues instead and drains when a slot frees (this is the livelock guard: two oversubscribed chats must not abort each other's turns forever). A session whose turn closes while chats are queued yields its slot immediately rather than holding it until the idle reaper. Every limiting event (preempted mid-turn, queued for a slot, evicted with work still owed) emits an explicit `resilience.session.*` event into the affected chat's timeline — being limited is visible, never silent.

### Context Tree Binding

Client Runtime must treat Context source authority as **agent-scoped runtime
context**, not as process-wide user context.

A single Client process may bind agents from multiple organizations over one WebSocket. Therefore the local runtime resolves the tree after `agent:bind` / `agent:bound`, through the agent-scoped API and the SDK instance carrying that agent's `X-Agent-Id`. The server reads the agent's organization and returns that organization's Context Tree configuration. User primary/default organization may still support legacy member-scoped discovery surfaces, but it is not a fallback for runtime workspace context.

The explicit bound/unbound/invalid response resolves one of three sources. A
valid binding selects the per-Agent remote clone at
`<agentHome>/context-tree`; authoritative unbound selects
`<agentHome>/local-context` only before that Workspace has ever observed a
remote binding; unavailable, conflicting, or invalid authority fails closed as
none. Once remote is observed, a monotonic Workspace latch permanently removes
automatic Local fallback without becoming authority to restart stale remote
coordinates. The detailed decision lives in
[Agent-Private Local Context](../../context-management/agent-local-context.md).

Each AgentSlot owns initial resolution and re-authorization before every new
or resumed provider route. One source is projected through the manifest,
identity, briefing, Managed Read/Write Skills, and handler admission. A source
change strictly retires the prior handler before replacement; unresolved
authority preserves an already complete non-none projection but does not admit
a new route. Resolution remains inside the slot lifecycle and never falls back
to process-wide member context.

---

## Worktree Lifecycle

The cwd is **per-agent home**, not per-chat. All chats for a given agent share one directory at `<dataDir>/workspaces/<agent>/`. Stable agent/org material (identity, prompt resources, Context Tree binding, source-repo declarations, and First Tree operating rules) flows through the shared on-disk briefing — `<cwd>/AGENTS.md` is the source file and `<cwd>/CLAUDE.md` is a symlink to it, so Codex (walks for `AGENTS.md`), Claude Code (loads `CLAUDE.md` via its project setting source), and Kimi (runs in that agent cwd) share the same stable workspace material. Per-chat differentiation (Current Chat Context: chat id, topic, description, title, participants, and delegate owner) is injected through the provider/session prompt path instead of that shared file. Claude SDK and TUI sessions use their provider prompt channels; Kimi supplies it as `roleAdditional` on create and resume; Codex, which has no dedicated system-prompt channel, consumes one escaped JSON payload on the next provider turn after session start/resume. Queued user input must not consume that one-shot payload before a messageful start/resume turn enters the provider, because inbox ACKs are tied to the concrete prefix that actually crossed into provider processing.

Inside that agent home there are three Git lifecycle namespaces plus an
optional Agent-private live filesystem Tree. The runtime **declares** the Git
namespaces (briefing + workspace manifest) but performs **no git lifecycle
operation** on them — the agent manages them per the protocol injected into its
briefing. The one exception is a read-only `git status` on the bound remote
Context Tree clone for tree-write telemetry, scoped to that single namespace
and described in *Read-Only Telemetry Exception* below.

| Namespace | Path | Lifecycle |
| --- | --- | --- |
| Predeclared source repos (`runtimeConfig.gitRepos`) | `<agentHome>/source-repos/<localPath>/` | Agent clones on first use (`git clone --bare`, no working tree) + `+refs/heads/*:refs/remotes/origin/*` refspec + fetch; **every read AND write goes through a worktree** branched off `origin/<default>`; the bare path itself is never read or written directly |
| Remote Context Tree clone | `<agentHome>/context-tree/` | Agent clones on first use (regular working tree); the `first-tree tree tree` reader command runs `git pull --ff-only` before every listing (built-in freshness); read in place, tree writes branch a worktree and go through a PR |
| Agent-private Local Context | `<agentHome>/local-context/` | Guarded live filesystem Tree shared by that Agent's Chats; no Git, pull, snapshot, worktree, PR/MR, Cloud publication, or automatic migration; freezes in place after remote observation |
| Per-task worktrees | `<agentHome>/worktrees/<task>/` | Agent creates them off freshly-fetched `origin/<default>` — a short-lived **read worktree** for scanning a bare source, or a **task (write) worktree** held for the life of a PR — and removes them when done |

Operator code never places files anywhere under `<dataDir>/workspaces/`.

### Spawned-Agent CLI Path

`FIRST_TREE_HOME` is the channel's state/config/data/logs home, not a CLI
installation prefix. Ordinary spawned-agent environment construction must not
derive a CLI bin directory from `FIRST_TREE_HOME`, and it must not make
`$FIRST_TREE_HOME/bin` a product-level PATH contract. Bare `first-tree*`
commands inside an agent turn resolve through the inherited host `PATH` unless
the parent runtime or harness explicitly supplies `FIRST_TREE_CLI_BIN_DIR`.

`FIRST_TREE_CLI_BIN_DIR` is the explicit input for per-channel CLI shims in
isolated harnesses and workspace-only sandbox flows. It is preferred over any
home-derived fallback because it says "this directory contains the channel CLI"
rather than overloading the state home. A workspace-only sandbox may still
mount `$FIRST_TREE_HOME/bin` as a legacy fail-closed fallback when no explicit
CLI bin directory is present, but new runtime paths should pass the explicit
directory instead. This keeps missing harness setup visible instead of silently
falling through to a stale global CLI while preserving `FIRST_TREE_HOME` as
state storage.

### Agent-Managed Repo Model

The runtime's Git responsibility ends at **declaration and observation**: it resolves binding coordinates from the server, renders them — together with the management protocol — into the briefing, and writes the W1 workspace manifest. All Git lifecycle execution (clone, fetch, pull, worktree add/remove) is the agent's, driven by the briefing protocol. Local Context is the separate guarded live-filesystem path described above.

Rationale, as standing constraints:

- **Git worktrees are the concurrency answer; a runtime-updated checkout fights it.** Concurrent chats of one agent share each clone. Any destructive runtime update (a `checkout -B` to the latest default branch) needs in-use / dirty / local-commit guards to avoid yanking files out from under a live chat — and those guards inevitably converge on "never update", leaving every chat on a stale checkout. With no runtime-maintained working tree to protect, the guards (and their failure modes) do not exist.
- **Source clones are bare; reads and writes both go through worktrees.** A bare clone has no working tree, so it can never go stale-misread or dirty and concurrent chats can't trip over a shared checkout. Shipped skills (`first-tree-seed`, `first-tree-write`) and ordinary reads that used to scan `<workspaceRoot>/source-repos/<sources[i]>` directly now materialize a short-lived **read worktree** off `origin/<default>` and scan that; writes use a **task worktree** on a new branch. The `+refs/heads/*:refs/remotes/origin/*` refspec plus an initial fetch populate `refs/remotes/origin/*` so worktrees can branch off `origin/<default>` (a bare clone has none by default). Refresh is `git fetch` before branching the next worktree.
- **Source clones live under `source-repos/`, recorded by the manifest's `sourcesRoot`.** Each source clone is an immediate child of `<agentHome>/source-repos/` (`<agentHome>/source-repos/<localPath>`), grouping the agent-managed source clones apart from the remote tree clone (`<agentHome>/context-tree`), Local Context (`<agentHome>/local-context`), `worktrees/`, and workspace state dirs. The W1 `workspace.json` carries an optional `sourcesRoot` field — the runtime writes `"source-repos"` — and that field is the back-compat seam: present means this layout, absent means a legacy flat manifest whose sources sit directly at the workspace root, which the schema and shipped skills still read. `localPath` / `sources` entries stay single bare segments; the `source-repos/` prefix is layout, not part of the name. The runtime applies the prefix consistently across the briefing, the workspace manifest, codex `additionalDirectories`, the CLI workspace-status scan, and single-source doc-preview — the last only for the per-agent-home layout, since a legacy pre-#506 per-chat session keeps its flat per-chat base.
- **A remote Context Tree is a regular clone, read in place** (root `NODE.md`, domain files, pre-task hygiene, the tree CLI). It keeps a working tree — unlike source — precisely because it is read constantly and in place; forcing a worktree on every tree read would be all cost and no benefit. Freshness is a built-in tool guarantee, not agent discipline: the `first-tree tree tree` reader command runs `git pull --ff-only` before every listing (degrading to the local copy with a warning when the remote is unreachable), so the tree is current at every read-point rather than frozen at a session boundary — an active session can run for hours without a resume, so a session-edge refresh hook would leave busy chats stale. The asymmetry with source (bare vs regular) is deliberate: their access patterns are opposite — source must freeze for a PR's life, the tree must be as fresh as possible at every read.
- **Agent-private Local Context is a live filesystem Tree, not a repository.** The same Agent's Chats share it directly with last-write-wins semantics. Readers and writers recheck live unbound authority and full-tree validity at their completion boundaries; there is no content lock, stable snapshot, history, rollback, or forge workflow. Remote observation freezes the files in place rather than deleting, uploading, or converting them.
- **Per-task worktrees branch from `origin/<default>` after a just-completed fetch.** A task (write) worktree then stays frozen for the task's life, so a PR is reviewed against the branch point it started from; a read worktree is removed as soon as the scan is done. The agent `git fetch origin` inside the bare clone before `git worktree add … origin/<default>` so the base is current.
- **Zero-deletion invariant.** The runtime never deletes a repo clone or a worktree — sibling chats may hold worktrees rooted in any clone, so removal is never safe to automate from the runtime. Worktree cleanup belongs to the agent at task close; clones dropped from config simply stop being declared.
- **A repointed source path fails closed; it never silently serves the old repo.** A source `localPath`'s configured URL can change (config repoints repo A → repo B at the same path). Since the runtime no longer manages clones, this invariant lives in the briefing protocol: before reusing an existing clone the agent verifies its `origin` canonically matches the declared URL, and on a mismatch it stops — no fetch, no worktree, and (honoring the zero-deletion invariant) no delete or re-point of the existing clone — reporting the mismatch to a human until resolved. Without it, an agent told to reuse an existing path as-is would serve worktrees off the stale repo while the manifest and briefing name the new one — a silent wrong-repo class the runtime-managed path used to guard and the agent-managed protocol must keep guarding.
- **Credential failures are reportable events, not silent degradation.** Git credentials are delegated to the **host environment** (credential helpers / ssh agent / on-disk keys); First Tree injects no org or per-agent token. Because the agent runs git itself, a missing credential surfaces in the agent's own command output, and the protocol directs it to report the failure to a human in the chat and continue on local state. The durable consequence is still **member-scoped reachability**: an agent can only reach a repo that the member whose machine hosts it can already reach — see [onboarding.md](../onboarding.md).

### Read-Only Telemetry Exception

One read-only git invocation survives in the runtime: `git status --porcelain` against the bound remote Context Tree clone, run by `ContextTreeGitWriteTracker` on tool-call boundaries to attach `git_status_delta` refs to successful terminal tool calls. Those refs support agent attribution for the Context tab's git-derived writes; they do not supply its complete write feed. This is **observation, not lifecycle**: it never mutates the clone, never runs against a source repo or Local Context, never touches the network, and never participates in clone/fetch/worktree management. The tracker also self-heals when the remote clone does not yet exist at session start (the agent-managed model legitimately has that gap until the briefing's clone protocol runs): it adopts an empty baseline the moment the clone appears, so the next successful tool call reports any dirty paths as deltas. Local Context has no Cloud IO or Web telemetry. See [`system/cloud/context-tree/context-tab.md`](../context-tree/context-tab.md) for the remote consumer side.

Legacy layouts are tolerated, never destroyed: a `context-tree` symlink into the retired shared `<dataDir>/context-tree-repos/` pool keeps working for reads until the agent replaces it (removing only the link) with a real clone; the pool itself is left for the operator to clean up.

### Managed Skill Reconciliation

Every handler settles Managed Skills before starting or resuming its provider;
handlers that can apply active configuration changes settle them before the
next affected turn. One Client reconciler combines the always-desired bundled
Core family with effective Team Skill resources and writes only the current
provider's native discovery root. The same source-publication boundary selects
the remote or Local variants of Read/Write under their stable public names and
publishes them coherently with manifest, identity, briefing, and provider
admission.

Effective Team Skill rows retain derived inline fields for rolling
compatibility and may carry an immutable attachment descriptor. Once a
descriptor is present—or the workspace has persisted attachment-backed
authority for that Resource—the complete attachment bundle is the one-way
projection source. The Client resolves it through the authenticated attachment
API and applies the same portable bundle and manifest contract used at Server
admission; it does not downgrade the Skill to inline content when attachment
resolution is temporarily unavailable.

The Team resource-config version is a persistent monotonic fence. A lower
authoritative version cannot mutate Team targets, an equal version may retry
failed convergence, and a higher version advances the fence before any new
snapshot-driven Team filesystem mutation. Recovery of an already-journaled
transaction runs first because it completes or rolls back the prior fenced
state rather than applying the incoming snapshot. Configuration unavailability
still permits Core convergence but preserves last-known-good Team targets, so
administrative revocation is explicitly eventual until an authoritative
snapshot returns.

The agent home is shared by concurrent Chats and may be opened by more than one
Client process. Projection therefore uses both in-process serialization and a
workspace-scoped writer lock. Each target exchange or removal is recoverable
from a persistent transaction record; unknown state, ambiguous recovery facts,
and future schemas fail closed. Provider switching installs and verifies the
new target before retiring an owned old-provider target. Only targets proven by
the managed ledger may be cleaned up, and unmanaged name conflicts are
preserved.

Before publication, the Client re-verifies every ledger-owned target in the
active provider root, including preserved Team last-known-good content. Drifted
or unreadable targets must leave provider discovery through a bounded
quarantine before execution can continue. If reconciliation, removal, recovery,
or lock contention cannot prove discovery safe, provider start, resume, or the
next affected turn is blocked; lock contention may degrade to an ordinary
availability failure only when the active discovery root is provably empty.

Work blocked before provider admission remains unACKed recovery debt and keeps
its accepted head plus later tail in FIFO order. A persistent unsafe discovery
window emits a durable, actionable retry signal at a bounded cadence so the
operator can see why progress is parked, but that signal is neither a terminal
notice nor ACK authority. Once discovery is safe, the same head resumes before
its tail; suspend or shutdown cancels the local wait and returns still-unentered
work to recovery without orphaned timers or provider processes.

Source revision plus a digest of the complete final installed directory is the
Skill drift key; the bundled CLI version is not. There remains no tree-HEAD
drift trigger because no workspace artifact is derived from Tree content. The
briefing consumes the same reconcile result's verified Team rows and never
publishes their filesystem paths. A pre-redesign Claude transcript that must
resume from its legacy per-Chat cwd treats that cwd as a separate narrow Skill
projection and state boundary; it does not run the broader agent-home
bootstrap there.

---

## Connection Management

The Client uses a single multiplexed WebSocket connection (ClientConnection) shared by all agents in the process.

### ClientConnection Protocol

```
Client                              Hub Server
  │── WS connect + member JWT ─────▶│
  │── client:register ─────────────▶│  (clientId, hostname, os, sdkVersion)
  │◀─ client:registered ───────────│
  │── agent:bind ──────────────────▶│  (agentId, runtimeType, runtimeVersion)
  │◀─ agent:bound ─────────────────│  (agentId, displayName, ...)
  │◀─ inbox:deliver ───────────────│  (entryId, inboxId, chatId, message)
  │── inbox:ack ───────────────────▶│  (entryId, after handler turn closes)
  │── inbox:recover ───────────────▶│  (chatId, when no healthy live handler can accept new input)
  │── agent:bind ──────────────────▶│  (second agent, different runtime)
  │◀─ agent:bound ─────────────────│
  │══ ready ═══════════════════════│
```

The WebSocket is authenticated once with the member JWT; `agent:bind` no longer
carries a per-agent token. Each agent slot binds with its agent id and runtime
metadata, and a single heartbeat covers the multiplexed connection.

- **Primary: WebSocket data plane** — the server pushes `inbox:deliver` frames
  directly to the bound agent slot. The Client dispatches the message into the
  matching session and sends `inbox:ack` after handler completion or after a
  normal suspend for messages already consumed by the provider turn.
- **HTTP inbox is debug-only** — `GET /agent/inbox` remains for diagnostics,
  admin scripts, and curl-style inspection. The runtime does not run an
  always-on polling fallback, and ACK / renew flow only over the WebSocket
  data plane.
- **Reconnection:** Exponential backoff (1s → 2s → 4s → ... → 30s max). On
  reconnect, the Client re-registers and re-binds all agents automatically. The
  bind path resets still-delivered inbox rows back to pending, drains the
  backlog as `inbox:deliver` frames, and relies on Client deduplication to
  absorb any duplicate deliveries. See
  [inbox-delivery.md](../chat/inbox-delivery.md) for the chat delivery
  contract.
- **Same-socket chat recovery:** When new input arrives for a chat with no
  healthy live handler, the Client asks the server to reset delivered-but-
  unacked rows for that chat and redeliver the chat backlog before resuming or
  starting a handler.
- **Inbound frame cap:** the client sets `ws`'s `maxPayload` to
  `WS_CLIENT_MAX_PAYLOAD_BYTES` (8 MiB, override via
  `ClientConnectionConfig.maxPayload`) — the same constant the server enforces
  when serializing an `inbox:deliver` bundle. When a bundle would exceed it,
  the server trims the oldest bundled preceding context; the trigger message
  is never trimmed. An over-bound trigger is logged and withheld, retried on
  every recovery cycle, and reaches the terminal `undeliverable` inbox status
  after `INBOX_DELIVER_MAX_ATTEMPTS` cycles (the row stops replaying and
  ACK-through skips it, so the chat recovers). Only `pending` and `delivered`
  are retryable; `undeliverable` is terminal and stays quarantined even when
  the sender-side config changes — the sender's frame bound is clamped to the
  protocol constant, and redelivering the message body is an explicit
  management action (drop it, or shrink it via a new message and a new inbox
  entry). Without the cap, `ws` accepts
  frames up to its 100 MiB default and buffers the whole payload before it is
  stringified and parsed. An oversized frame is rejected on the frame header
  and surfaces as an `error` with code `WS_ERR_UNSUPPORTED_MESSAGE_LENGTH`;
  the socket then closes and the normal reconnect path takes over.

### Activity Reporting

Agent slots report runtime state changes through ClientConnection:

| Event | Reported State |
|-------|---------------|
| Agent bound to Client | `idle` |
| Session start / resume | `working` + description |
| All sessions idle | `idle` |
| Handler detects stuck (no output + no prompt) | `blocked` |
| Handler exception | `error` + errorMessage |
| Agent unbound / Client disconnect | Server resets to `null` |

The Server stores the agent-global aggregate on the presence record (`agent_presence.runtime_state`) for admin-overview / fault-notification consumers — the path that reports "is the agent doing anything anywhere". For the per-`(agent, chat)` composite status surfaces (chat-list dot, sidebar agent panel, compose status bar), the authority is the per-chat `agent_chat_sessions.runtime_state` + `runtime_state_at` pair, freshness-stamped by a client re-affirm every ~20 s ±20 % jitter. The agent-global field is double-written while admin / fault consumers still read it; once they migrate to per-chat reads, the field is dropped. See [`system/cloud/chat/sessions-and-status.md`](../chat/sessions-and-status.md) for the per-chat projection rules.

### Heartbeat (M1)

Client sends `heartbeat` WebSocket messages every 30 seconds. Server updates `agent_presence.lastSeenAt`. A server background task checks every 30s: agents with `lastSeenAt` older than 60s (2× heartbeat interval) are marked `stale`, triggering an "Agent unresponsive" notification. This detects zombie connections that WebSocket alone cannot (silent network failures, proxy timeouts).

### Server-to-Client Session Commands (M1)

M0's session protocol is one-directional: Client → Server (state reporting). M1 adds the reverse channel: Server → Client.

| WebSocket Message | Payload | Client Behavior |
|---|---|---|
| `session:suspend` | `{ agentId, chatId }` | Handler calls `suspend()`, session transitions to suspended |
| `session:resume` | `{ agentId, chatId, message? }` | Handler calls `resume()`, session transitions to active |
| `session:terminate` | `{ agentId, chatId }` | Handler calls `shutdown()`, session is evicted |

Client confirms execution by reporting back via `session:state`. Commands to disconnected agents fail immediately — no queuing (live connection required for session commands to be meaningful).

### Smart Idle Detection (M1)

Handler-level detection replaces simple timeout for supported runtimes. The Claude Code handler detects three signals:

- **`idle`**: prompt character detected — agent is waiting for input.
- **`working`**: output stream activity — agent is producing content.
- **`blocked`**: no output + no prompt detected — agent is genuinely stuck.

Other handlers fall back to configurable timeout detection. `blocked` state persisting beyond a configurable threshold triggers a "Session stuck" notification. Thresholds are per-agent-type (coding agents may have longer think times).

### Session Text Output Reporting (M1)

Client Runtime reports assistant text and tool activity as session events for
live-work visibility. These traces are separate from durable chat history;
ordinary local eviction does not delete them. Their storage, retention, and
termination/archive boundaries are owned by
[Sessions and Status](../chat/sessions-and-status.md#session-events).
An agent delivers a human-visible reply through an explicit chat send or ask.

---

## Inbox Consumption

The Client-side consumption protocol:

1. **Receive** — An `inbox:deliver` frame arrives on the WS data plane. Server has already flipped the entry to `delivered` and stamped `deliveredAt` at this point. Debug HTTP polling is outside the runtime protocol.
2. **Recovery gate** — If no healthy live handler exists for the chat, the
   runtime does not hand the delivered frame directly to a stale or missing
   local session. It asks the server for chat-scoped recovery, which resets the
   unacked tail back to pending and redelivers it in order.
3. **Deduplication and in-flight tracking** — For frames that are admitted to a
   healthy local path, the runtime deduplicates by `(chatId, messageId)` and
   tracks concrete inbox entry ids per chat until the handler reports which
   messages it consumed or completed.
4. **Route** — By `chatId`: existing active Session → `inject`; suspended/evicted Session → `resume`; no Session → `start`.
5. **ACK** — Normal completion ACKs through the concrete message or batch the
   handler reports as completed. A turn-closed suspend ACKs only the consumed
   prefix that already entered the current provider turn. A manual operator
   suspend is a cancellation resolution for the provider-entered prefix: that
   prefix can be ACKed, while queued or otherwise unproven tail work remains
   unacked as recovery debt. A concurrency preemption of an uncommitted turn
   ACKs nothing (all entries stay `delivered` as redelivery handles).
   Permanent terminal failures keep the existing terminal-ACK posture so
   deterministic poison inputs do not loop forever; forward-result write
   failure is treated as terminal for the same reason.

Local deduplication limits repeat admission while work remains tracked. The
Server's at-least-once recovery contract still applies: an interrupted,
unacknowledged turn may run again, and a dedup hit alone is not completion or
ACK evidence.

### Recovery via bind reset and chat recovery

`ctx.markCompleted` is the only path that acks an in-flight entry on the happy path. If the client process dies mid-turn, the entries it had enqueued in `inFlightEntries` are lost from local memory but stay `delivered` server-side. On the next `agent:bind`, the server (`services/inbox.ts::resetDeliveredForInboxes`) flips every still-`delivered` entry for the bound inboxes back to `pending`, and `drainBacklogForAgent` redelivers them so a fresh session picks the work up — claude-code / codex `handler.resume` against the `SessionRegistry`-persisted `claudeSessionId`/`threadId` keeps the LLM context intact.

Bind reset is the broad recovery boundary for reconnects, process restarts, and
client crashes. Chat recovery is the narrow same-socket boundary with two
triggers: lazily, when new input arrives for a chat that has no healthy live
handler; and proactively, when the runtime itself interrupts a turn
(concurrency preemption) or discards a session with work still owed
(`max_sessions` eviction) — a quiet chat must not depend on future input to
get its interrupted task back. Both paths leave unacked rows durable on the
server and redeliver them before new work is admitted to the handler.

`retryCount` is intentionally **not** incremented on the bind-reset path: a client crash is not a "delivery attempt failed" event, and bumping the counter on every reconnect would compound to a `failed`-ish state under flaky networks. There is no time-window reaper either — a `delivered → pending` scanner with `maxRetryCount` / `inboxTimeoutSeconds` knobs would fire on long legitimate turns and on noisy reconnects, producing more loss than the bind-reset path does. Death-loop protection for genuinely-stuck entries is deferred to a future monitoring layer.

### Dedup-hit rule

A dedup hit never proves that the server-side entry was durably ACKed. It only
proves this process has already seen the `(chatId, messageId)` key. If the
matching entry is still in local in-flight tracking, the runtime leaves ACK to
the eventual completion path. If local tracking was cleared by suspend,
eviction, or unknown failure, the dedup key is cleared with it so redelivery can
enter the recovery path rather than being treated as completed work.

### What each wire state means

| Wire state | Meaning |
|------------|---------|
| `pending` | Server has the entry; no client has claimed it yet (initial state, or a bind-reset just flipped it back from `delivered`). |
| `delivered` | A client has the frame and is responsible for processing it. May be: (a) actively running through the handler, (b) sitting in `inFlightEntries` waiting for the handler's turn to complete, (c) effectively orphaned because the previous attempt died mid-turn — recovered by the next `agent:bind`. |
| `acked` | The owning client's handler reported `markCompleted` (or `drainAllInFlightEntries` ran on terminate / permanent error) and the ack frame landed server-side. |
| `failed` | **Defined in the inbox state enum but written by no current code path.** Its historical writer has been removed; nothing on `main` now flips an entry to terminal `failed`. Regular agent-runtime agents never enter `failed`; their lifecycle is `pending → delivered → acked`, with `delivered → pending` bind-reset cycles in between if any attempt died mid-turn. |

## Context Synchronization

Keeping a remote Git-backed Context Tree current is the **agent's**
responsibility on both sides: reads stay fresh through the pull-before-read
protocol (see *Agent-Managed Repo Model*), and writes follow the tree-PR-first
discipline the briefing and skills prescribe. Agent-private Local Context has
no pull or PR path: reads and writes operate on the shared live filesystem and
must recheck unbound authority plus full-tree validity at their completion
boundaries. A none source performs no Tree synchronization and does not impede
ordinary non-Tree work. A runtime-side hook that automatically writes context
on session eviction remains exploratory and is not wired into any source mode.
