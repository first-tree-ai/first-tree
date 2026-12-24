---
title: "Hosted Service"
description: "managed First Tree Cloud service boundary"
soft_links:
  - /system/cloud/release/NODE.md
  - /system/cloud/runtime/NODE.md
  - /system/cloud/github/github-app.md
  - /system/cloud/context-tree/context-tab.md
---

# Hosted Service

First Tree Cloud is a managed service operated by the First Tree team. Users of
the managed service do not operate a server. Their operational surface is
to sign in, connect local computers, configure team resources and Context Tree
bindings, and connect the GitHub App only when the team wants GitHub-specific
automation such as installation-backed repo catalogs, webhook delivery, Context
Reviewer, or private GitHub-hosted Context Tree snapshots.

---

## Decision

**Deployment documentation in the Context Tree describes the managed-service
boundary, not customer runbooks.**

The source repo contains server packaging because First Tree builds and runs its
own environments. The same image can run on a user's infrastructure; the
[self-hosting guide](../../../self-hosting.md) is the runbook for that case.

## Service Boundary

| First Tree operates | User/team operates |
| --- | --- |
| Hosted Web Console and Admin API. | Local computers connected with the channel-correct CLI. |
| PostgreSQL-backed server state and migrations. | Local runtime prerequisites such as Claude Code, Codex, Git, and OS service permissions. |
| GitHub App credentials for each Cloud environment. | GitHub App installation and scope when the team uses GitHub-specific automation. |
| Server-advertised command version and release channels. | Agent workspaces, source repos, and Context Tree authoring through Git-native review. |

The local Client daemon is part of the product but not part of the hosted
server. It runs on the user's machine, authenticates with the member JWT, and
connects back to Cloud over the supported Client runtime path.

## Server Artifact

The server image is the internal First Tree deploy artifact. It runs the
Fastify API, serves the embedded Web SPA, applies database migrations at boot,
and exposes the health endpoint used by the hosting environment.

The image includes the server-managed Context Tree snapshot dependencies it
needs, such as git for mirror fetches. Configuration is resolved through the
shared config system and environment variables, but this node intentionally does
not duplicate the code-level env catalog.

## Configuration Boundary

Durable product configuration belongs in the domains it affects:

| Configuration | Owner |
| --- | --- |
| GitHub App credentials and installation behavior | [github/github-app.md](../github/github-app.md) |
| Context Tree repo/branch binding | [context-tree/binding.md](../context-tree/binding.md) |
| Release channel, CLI package, bin name, update behavior | [channels-and-updates.md](channels-and-updates.md) |
| Local daemon service and runtime recovery | [runtime/](../runtime/NODE.md) |
| Agent identity and bind authorization | [agents/](../agents/NODE.md) |

This keeps release docs from becoming a stale copy of code defaults or a
second CLI reference.
