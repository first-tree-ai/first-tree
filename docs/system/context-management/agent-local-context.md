---
title: "Agent-Private Local Context"
description: "Managed Agent fallback Context authority, live-filesystem semantics, and the one-way transition to Team remote Context."
soft_links:
  - /system/architecture.md
  - /system/cloud/agents/agent-behavior-steering.md
  - /system/cloud/runtime/client-runtime.md
  - /system/context-management/task-skill-design.md
---

# Agent-Private Local Context

## Decision

A managed Agent resolves exactly one Context source for each new or resumed
provider route:

- a valid Team binding selects the remote Context Tree;
- an authoritative unbound response selects an Agent-private Local Context
  only while that Agent Workspace has never observed a remote binding; and
- missing, unreadable, conflicting, or invalid authority selects no Context
  source rather than granting Local fallback.

Local Context lives at `<agentHome>/local-context/`. It is shared by that
Agent's Chats on the same host and isolated from every other Agent. The Client
projects the selected source consistently through workspace identity, the
workspace manifest, the generated briefing, the public Read/Write Skill names,
and provider admission so one route cannot mix authority from different
sources.

Observing any valid remote binding records a monotonic Workspace latch and
freezes Local Context in place. The latch is evidence that Local fallback is no
longer safe; it is not a lease that authorizes an old remote source. If later
authority is unbound or unavailable, Local does not reactivate and the runtime
does not restart the previously observed remote source from stale coordinates.

## Rationale

Agents on authoritatively unbound Teams still need durable context across
Chats, but the absence of Team configuration must not turn a transport error,
malformed response, or invalid binding into permission to invent a new source
of truth. Keeping Local Agent-private supplies that continuity without
presenting unreviewed host-local content as Team knowledge. The one-way remote
observation boundary prevents split-brain use after the Team adopts a shared
Tree, while the single projected source keeps prompts, Skills, filesystem
coordinates, and provider routes aligned.

## Constraints

- Local Context follows the normal Context Tree content model, but it is not
  Team-approved truth. It has no Git history, Cloud Tree IO, forge review,
  Reviewer, Audit, Seed, Web status, publication, automatic upload, or later
  merge into a remote Tree.
- Reads and writes operate on one live filesystem Tree. There is no content
  lock, immutable snapshot, candidate, fingerprint, journal, rollback, or
  per-write approval; concurrent work is last-write-wins and readers may see
  moving state.
- A reader may create the first deterministic scaffold only when it atomically
  creates the Local root. It must never repair an existing invalid Tree. A
  writer may perform mechanically provable repair, but every reader and writer
  must revalidate the full Tree and current unbound authority at its completion
  boundary.
- The Local root is a fixed real directory inside the Agent Workspace. Identity
  mismatch, symlinks, path escape, special files, unsafe size, corrupt latch
  state, or unreadable authority fail closed.
- A consistently tree-less Workspace remains a supported source state for
  ordinary non-Tree work. An unresolved transition away from an already
  published non-none source preserves the last complete projection and refuses
  a new provider route rather than publishing a partial or mixed state.
- Agent removal, pruning, purge, and computer reset must identify Local Context
  they will delete as permanent, unmigrated data loss. Parking and restoring a
  Client carries the whole Agent Workspace without a Local-specific copy path.

## Cross-Domain

The Server-to-Agent binding contract distinguishes bound, unbound, and invalid
states explicitly. Client Runtime owns source resolution, the remote-observed
latch, atomic projection, route re-authorization, and strict retirement when a
handler's source changes. The CLI owns guarded live-root resolution and
filesystem hierarchy browsing. Managed Skill reconciliation preserves the
public `first-tree-read` and `first-tree-write` identities while selecting the
matching remote or Local workflow payload.
