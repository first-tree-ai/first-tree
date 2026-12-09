---
title: "Cloud Rate Limiting"
description: "Cloud HTTP rate limiting is an actor-aware safety backstop, not a product quota."
soft_links:
  - /system/cloud/NODE.md
  - /system/cloud/release/hosted-service.md
  - /system/cloud/github/github-app.md
---

# Cloud Rate Limiting

## Decision

Cloud HTTP rate limiting is a coarse actor-aware safety backstop. It protects
the managed service from runaway clients, agent loops, or abnormal
unauthenticated traffic; it is not a customer-facing quota, tier limit, or
abuse-scoring system.

## Rationale

Normal First Tree Cloud use is bursty: members can keep multiple Web Console
tabs open, Context views poll, local Clients refresh authentication, and several
agents can work under the same manager. Low route-specific caps create false
429s and duplicate policy facts. A coarse actor-aware limiter preserves an
emergency brake while product semantics stay in auth, membership, message
fan-out, inbox delivery, and GitHub webhook verification.

## Constraints

- Prefer authenticated actor identity when attributing requests. Agent runtime
  traffic must isolate by agent before falling back to the manager user, and
  public unauthenticated requests fall back to client IP.
- Server-side rate limits must stay high enough that normal product use does
  not encounter 429s. If stronger abuse controls are needed, design them from
  observed evidence rather than reintroducing low route defaults.
- Rate limiting must not become the source of product quota, billing tier, or
  tenant entitlement semantics.
- Keep this policy compatible with Cloud's stateless-server principle; do not
  add MQ or new shared limiter state just to enforce this backstop.
- Public ingress still depends on the hosted-service boundary: production
  traffic should enter through the controlled reverse proxy/CDN path, with
  origin ports not directly exposed.

## Cross-Domain

GitHub webhook integrity belongs to GitHub App HMAC verification; the rate
limiter is only a backstop for anomalous delivery volume. Context Tree snapshot
availability and chat message semantics remain owned by their Cloud domains
rather than by route-level throttles.
