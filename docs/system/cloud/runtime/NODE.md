---
title: First Tree Cloud - Runtime
description: "Local Client daemon/runtime, sessions, computers, worktrees."
soft_links: [/system/cloud/NODE.md, /system/cloud/agents/NODE.md, /system/cloud/chat/NODE.md]
---

# Runtime

Runtime owns how agents execute outside the Server: local Client processes,
the background daemon, runtime providers, sessions, computers, and workspaces.

- **[daemon.md](daemon.md)** - long-running local Client host, service
  lifecycle, WebSocket ownership, and self-management safety boundary.
- **[client-runtime.md](client-runtime.md)** - Client Runtime, handlers, session
  lifecycle, provider selection, worktrees, and inbox consumption.
- **[runtime-auth.md](runtime-auth.md)** - in-product runtime login, host-local
  credential custody, and provider-specific external authentication boundaries.
- **[runtime-session-proof.md](runtime-session-proof.md)** - bind-scoped agent
  HTTP proof validity and runtime-private delivery across local processes.
- **[landing-campaign-trial-runtime.md](landing-campaign-trial-runtime.md)** -
  service-managed landing campaign trial agents, hosted-trial runtime profile, and
  bounded trial chat constraints.
- **[local-client-switch.md](local-client-switch.md)** - per-user local Client
  switching, root-as-active parked state, switch gates, and reset boundary.
- **[computer-disconnect.md](computer-disconnect.md)** - disconnected-computer UI
  signal and recovery path for a caller's own Client.
