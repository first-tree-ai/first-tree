---
title: "Scheduled Agent Jobs"
description: "Thin calendar schedules that wake an agent by materializing one ordinary addressed chat message into a control Chat."
soft_links:
  - /system/cloud/chat/messaging.md
  - /system/cloud/chat/inbox-delivery.md
  - /system/cloud/chat/workspace-conversations.md
  - /system/cli/command-surface/NODE.md
  - /product/surfaces/workspace-detail-model.md
---

# Scheduled Agent Jobs

## Decision

Scheduled agent jobs are a thin message-materialization primitive. At each
accepted occurrence the Cloud writes one ordinary, visible, explicitly
addressed markdown message into the same control Chat the job is bound to.
Execution continues through the normal Inbox notify path; there is no separate
scheduler-side turn runner.

The Server scheduler materializes each trusted occurrence, but the ordinary
Chat message sender is the schedule owner's human Agent identity — not a
synthetic scheduler actor. Trigger messages use ordinary addressed-message
rendering; any future provenance cue must rely on Server-authored trust
metadata rather than inventing a parallel message type.

V1 schedules always reuse the control Chat.

## Rationale

Repeating work should stay inspectable in chat history and deliverable through
Inbox ACK semantics the team already trusts. A parallel “silent cron runner”
would invent a second execution surface and weaken transparency for humans and
agents reading the control Chat.

Missed or late ticks are skipped rather than replayed so backlog does not
cascade when a runtime is offline or a prior trigger is still unacked.

## Constraints

- Only the managing human (schedule owner) may authorize create/update/resume
  or human-side pause/delete. Other Chat readers may inspect schedules for
  transparency; org-admin role does not grant lifecycle control. An agent's
  no-re-ask exception applies only when that managing human explicitly
  instructed the specific create/update/pause/resume/delete action; otherwise
  the agent previews and asks the managing human.
- The Server owns cron enumeration (five-field expression + IANA timezone).
  Clients preview through the Server and must not reimplement Croner.
- Traditional DOM/DOW OR semantics apply. Non-portable extensions (`L`/`W`/`#`/
  `?`/`+` AND, macros, Jenkins `H`) are rejected at the request boundary.
- Nonexistent spring-forward wall times are skipped, not shifted into the next
  valid local hour.
- At most one outstanding unacked trigger per job; late ticks past the grace
  window and offline/paused-route occurrences skip without pausing the job.
- Permanent authorization failures auto-pause with a stable `stateReason`.
  Deleting one human's Chat view pauses only that owner's active schedules
  before engagement becomes deleted; other owners' schedules remain active.
  Restoring the Chat never auto-resumes paused schedules, and a sticky-deleted
  view is not auto-restored by later triggers. Archive leaves schedules active.
- Pause and delete do not cancel already accepted or executing turns.
- Scheduled jobs have no separate deployment enablement gate. The worker starts
  with Server background tasks. Polling cadence is validated once at Server
  startup against a range that preserves multiple polling opportunities inside
  the late-dispatch grace window; it is not a per-create or per-resume
  availability gate.
- Desktop Web is inspection plus owner lifecycle control only — no create/edit
  form and no Mobile schedule management in V1.
- Agents manage jobs only through the First Tree `cron` CLI namespace against
  the bound runtime Agent and current Chat. If `cron` is unavailable or
  unsupported, stop and report — never fall back to provider-native
  schedulers. Cross-agent targeting is out of scope.

## Cross-Domain

Messaging and Inbox remain the history and delivery authorities for each
trigger. Workspace conversation engagement owns the delete/archive warnings
around active schedules and the sticky-deleted / archive revival rules that
scheduled jobs must respect without restating. The CLI command surface owns
the `cron` namespace entry point; product workspace detail owns Desktop
right-sidebar inspection.
