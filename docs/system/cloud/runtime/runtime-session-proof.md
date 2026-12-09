---
title: Runtime-Session Proof Delivery
description: "Bind-scoped agent HTTP proof validity and runtime-private cross-process token delivery."
soft_links:
  - /system/cloud/agents/runtime-binding.md
  - /system/cloud/runtime/client-runtime.md
---

# Runtime-Session Proof Delivery

## Decision

Every successful agent bind mints a new bind-scoped runtime-session token for
the bound agent and Client. The Server persists the Client identifier, token
hash, and bind time, but not the plaintext token or a time-to-live. The token is
the current proof for agent-scoped HTTP until a later successful bind
supersedes it or a server-side lifecycle action revokes or invalidates it.

Explicit agent unbind, operator disconnect, agent suspension, and a committed
runtime switch revoke the current proof. Validation also fails when the agent
is inactive or the bound Client is retired. Closing the transport or ending a
local process does not by itself revoke a proof that remains current on the
Server.

The Client may materialize the current token in a runtime-private per-agent
file as a mutable handoff to local child processes and CLI calls. This file is
not an agent identity mirror, bind credential, or user-managed configuration
surface. Possession cannot authorize a bind, select another agent, replace the
member JWT, or bypass the authorization checks defined by
[agent runtime binding](../agents/runtime-binding.md).

## Rationale

An environment-only token value becomes a stale snapshot when a provider or
CLI process outlives a bind. After reconnect and rebind mint a new proof, that
process would keep sending the old value and lose agent-scoped HTTP access. An
in-memory provider keeps daemon-owned calls current but cannot update an
already-running child process. A private mutable file lets both in-process and
child-process callers resolve the Server-current proof without projecting its
plaintext value through the child environment.

## Delivery Constraints

- The runtime directory is private to the local OS user, and each bound
  agent's token file is mode `0600` inside a mode `0700` directory.
- Every successful bind atomically replaces the file with the newly minted
  token. Existing file contents never participate in bind or token reuse.
- Child-process environments receive only the current token-file path.
  Inherited token values and stale token-file paths are removed before the
  current path is injected.
- Agent-scoped HTTP resolves the file for every request and retry. A missing,
  empty, or unreadable file never falls back to an inherited token value.
- Orderly slot stop and failed-start cleanup remove the file. Local cleanup is
  not the proof-validity authority: after an abnormal exit, leftover bytes can
  remain the valid current HTTP proof until a later successful bind supersedes
  them or a server-side lifecycle event revokes or invalidates them. The next
  successful bind replaces the file before runtime work resumes.
- Token plaintext remains on the local runtime host. Server-side persistence is
  hash-only, while user, membership, manager, and Client ownership checks
  remain mandatory at bind time.

## Domain Boundary

The Agents domain owns member-JWT bind authority and the distinction between a
bind credential and the resulting bind-scoped proof. The Runtime domain owns
local storage, child-process projection, request-time resolution, atomic
replacement, and cleanup. The wider process and slot lifecycle remains in
[Client Runtime](client-runtime.md).
