---
title: System
description: "Current First Tree system reality across architecture, Cloud, CLI, Context Tree management, and distribution."
soft_links:
  - /product/NODE.md
---

# System

The `system/` domain owns durable facts about how First Tree is implemented and
operated as software. Use it when the primary question is what the current
system supports, how the runtime is shaped, what constraints exist, or where a
technical responsibility lives.

This domain does not decide what the product should promise; that belongs to
`product/`.

## Leaf Nodes

- **[architecture.md](architecture.md)** — Cross-surface First Tree architecture, runtime invariants, and system-wide decisions.
- **[cloud/](cloud/NODE.md)** — Collaboration platform reality: messaging, agent management, admin surface, auth, permissions, and server-side runtime facts.
- **[cli/](cli/NODE.md)** — User-facing `first-tree` command surface, namespace routing, cross-namespace behavior, and command packaging facts.
- **[context-management/](context-management/NODE.md)** — Context Tree management system reality: the workspace manifest and Web-managed workspace provisioning, agent-driven tree creation and binding, validation, sync, and shipped skill payloads.
- **[distribution/](distribution/NODE.md)** — CI/CD, npm release mechanics, package publishing, and release-channel behavior.
