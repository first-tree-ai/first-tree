---
title: "Web Product Analytics and Session Insights"
description: "Production-only Web Console session insights, content masking, and privacy review constraints."
soft_links:
  - /system/cloud/release/NODE.md
  - /system/cloud/web-console.md
  - /system/cloud/release/channels-and-updates.md
---

# Web Product Analytics and Session Insights

## Decision

The production Web Console uses Microsoft Clarity for product analytics and
session insight telemetry. Clarity is enabled only on the production hosted Web
Console and is disabled for local development and staging hosts.

Clarity is layout/session telemetry, not content telemetry. The authenticated
app surface is masked by default so customer and workspace content rendered by
the Web Console is not uploaded in session recordings.

## Rationale

Hosted production session insights help the team diagnose confusing layout,
navigation, and browser-session behavior that error monitoring does not show.
Keeping Clarity production-only protects the production analytics project from
local and staging traffic, and it matches the release-channel boundary where
`cloud.first-tree.ai` is the production Web Console while staging runs on a
separate channel.

The Web Console routinely renders chat messages, agent traces, connect
commands, tokens, repository paths, and other customer/workspace text. Default
vendor-side sensitive-data classification is not a sufficient privacy boundary
for that content, because arbitrary visible text may not look like a credential,
email address, or form field. First Tree therefore treats masking as an app
boundary requirement rather than a dashboard preference.

## Constraints

- Clarity must not send events from local development or staging hosts into the
  production project.
- The authenticated Web Console app must stay masked by default for Clarity
  recordings.
- `data-clarity-unmask` or an equivalent unmasking mechanism may be added only
  for public/static surfaces whose exact rendered content classes have been
  privacy-reviewed.
- Session-insight telemetry must not become a path for collecting prompts,
  model output, tool output, connect tokens, repository paths, or other
  customer/workspace content.

## Cross-Domain

The global Web Console shell is described in
[web-console.md](../web-console.md). Release channel identity is
described in [channels-and-updates.md](channels-and-updates.md); the production
analytics boundary follows that channel split rather than a per-build secret or
per-environment custom artifact.
