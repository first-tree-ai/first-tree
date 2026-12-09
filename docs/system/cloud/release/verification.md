---
title: "Release Verification"
description: "release confidence boundary and the current cross-process verification gap"
soft_links:
  - /system/cloud/release/NODE.md
  - /system/cloud/onboarding.md
  - /system/cloud/runtime/client-runtime.md
  - /system/cloud/chat/messaging.md
---

# Release Verification

Release verification records the confidence boundary for Cloud changes that
cross Web, Server, CLI, Client, runtime, GitHub, or database process lines.

---

## Decision

**First Tree Cloud has no cross-process e2e framework right now. Automated
verification of behavior that spans process boundaries is a known gap; the
tooling and design for it are being rebuilt fresh rather than carried forward.**

In-process server tests (`fastify.inject`) and per-package unit tests still
guard code-level behavior. What is currently unguarded by automated tests is
the cross-process layer: real server boot + migrations + health, HTTP +
WebSocket protocol and inbox delivery, CLI handoff through the built dist
binary, GitHub webhook delivery, and TUI runtime behavior.

## Rationale

Cross-process behavior cannot be proven by in-process or unit tests, because
the failures live in the plumbing between processes — boot order, migration
state, real socket framing, dist-binary handoff, webhook delivery. An
e2e-class net that boots the real processes and drives them over their actual
boundaries is the only thing that exercises this layer, which is why one is
wanted back.

The previous local harness did not earn its keep: it ran only on manual
invocation, was never wired into CI, and so accumulated no regression
pressure — an unrun suite drifts out of sync with the code and gives false
confidence. A dead suite that nobody runs is worse than a clearly-absent one,
so it was removed. Under the quality split, deterministic code behavior is
guarded by testing while agent-backed behavior is characterized by eval.
Cross-process verification belongs to testing and is the pillar currently
missing an automated guard.

## Constraints

- Until a replacement lands, cross-process regressions are caught only by
  manual review and staging exercise, not by automated tests. Release and
  review decisions must treat this layer as unguarded.
- A replacement should be CI-gated (or carry an explicit scheduled-run policy)
  from the start. Leaving cross-process verification opt-in and manual is the
  exact failure mode that killed the prior harness; the replacement's value
  depends on it actually running.
