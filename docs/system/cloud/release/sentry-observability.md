---
title: "Sentry Observability"
description: "Sentry project split, default enablement, privacy boundary, and release identity for Web and Client error monitoring."
soft_links:
  - /system/cloud/release/NODE.md
  - /system/cloud/runtime/client-runtime.md
  - /system/cloud/web-console.md
  - /system/distribution/cicd.md
---

# Sentry Observability

## Decision

First Tree uses two Sentry projects for product-side error monitoring:
`first-tree-web` for the hosted Web Console and `first-tree-client` for the
local Client daemon/runtime. Web and Client Sentry are enabled by default for
their managed release paths, and Client keeps an explicit operator-controlled
off switch because it runs on user-owned machines. Both surfaces tag events
with the git commit SHA that produced the running artifact so errors can be
mapped back to the source revision that shipped them.

## Rationale

Web and Client have different sensitivity profiles, deployment boundaries, and
release cadence. The Web Console runs inside the managed service First Tree
operates; the Client runs on user computers, supervises agent work, and touches
local workspace paths, provider processes, and runtime credentials. Separate
Sentry projects keep retention, permissions, alert noise, and privacy review
scoped to the surface that produced the event instead of mixing hosted-service
browser failures with local-runtime failures.

Default enablement is appropriate because error monitoring is part of the
operated product quality loop, but the Client's local-machine boundary requires
an explicit disable path. A git SHA tag is the durable release identity shared
by Web builds, Docker images, and CLI/Client artifacts, so it is the stable
debug join key even when package versions, staging prereleases, and server
deploys move on different schedules.

Sentry is the error-monitoring vendor because it is mature in production use
and has an open-source self-hosted deployment path. That path keeps future
cost-control options open if hosted usage grows beyond the team's budget.

## Constraints

- Web events belong in `first-tree-web`; Client daemon/runtime events belong in
  `first-tree-client`. Do not combine them into one Sentry project.
- Client Sentry must remain operator-disableable even when it is enabled by
  default. The disable path is part of the local-runtime privacy boundary, not
  a development convenience.
- Web and Client events must carry the source git SHA for the running artifact.
  They may also carry channel, environment, package version, runtime provider,
  and platform tags when those help triage without exposing user content.
- Client events must not capture provider prompts, model output, tool output,
  shell stdout/stderr, bearer tokens, OAuth material, or unsanitized local
  workspace paths.
- Web events must preserve existing credential-scrubbing expectations for
  OAuth completion and invite-token routes.
- Source map upload and release metadata are release-pipeline concerns. Missing
  Sentry upload credentials should not turn a deployable artifact into a failed
  artifact unless the release owner intentionally promotes that check to a hard
  gate.

## Cross-Domain

The Client side is constrained by the local runtime boundary in
[client-runtime.md](../runtime/client-runtime.md): the daemon is a
distributed process running on user-owned machines, so observability must be
useful for product support without turning local agent work into hosted
telemetry. Release and CI wiring stays with [cicd.md](../../distribution/cicd.md);
this node records the product observability contract, not upload-command
syntax.
