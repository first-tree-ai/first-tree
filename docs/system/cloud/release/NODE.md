---
title: First Tree Cloud - Release
description: "hosted service, release channels, and verification boundaries"
soft_links:
  - /system/cloud/NODE.md
  - /system/cloud/onboarding.md
  - /system/cloud/runtime/NODE.md
  - /system/cloud/github/NODE.md
---

# Release

Release owns how First Tree Cloud is shipped, versioned, and verified. It
describes the hosted service. Operators who run their own server use the
[self-hosting guide](../../../self-hosting.md).

- **[hosted-service.md](hosted-service.md)** - managed Cloud service boundary,
  server image purpose, and what First Tree operates versus what user machines
  run locally.
- **[channels-and-updates.md](channels-and-updates.md)** - dev/staging/prod
  channel identity, channel-correct CLI bootstrap, and auto-update guardrails.
- **[sentry-observability.md](sentry-observability.md)** - Sentry project split,
  default enablement, privacy boundary, and release identity for Web and Client
  error monitoring.
- **[web-session-insights.md](web-session-insights.md)** - production-only Web
  Console session insights, content masking, and Clarity privacy constraints.
- **[verification.md](verification.md)** - release confidence boundary and the
  current cross-process verification gap (no e2e framework right now).
