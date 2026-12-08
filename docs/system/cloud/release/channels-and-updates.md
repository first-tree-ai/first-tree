---
title: "Channels And Updates"
description: "dev/staging/prod channel identity and CLI update contract"
soft_links:
  - /system/cloud/release/NODE.md
  - /system/cloud/onboarding.md
  - /system/cloud/runtime/daemon.md
---

# Channels And Updates

First Tree supports parallel dev, staging, and production environments. The
channel is not just a URL; it determines the CLI binary name, npm package,
home directory, service name, default server URL, and update channel.

---

## Decision

**Release channel identity is the single source of truth for every derived
CLI/server identifier.**

Server code reads its channel from configuration at boot. CLI code receives its
channel at build time. User-facing computer-connection surfaces do not
hand-roll install strings; they render the server-returned bootstrap command so
a staging server tells users to install staging and a prod server tells users to
install prod.

## Channel Table

| Channel | Bin | Alias | npm package | Portable installer | Home | Default server |
| --- | --- | --- | --- | --- | --- | --- |
| dev | `first-tree-dev` | `ftd` | none | none | `~/.first-tree-dev` | `http://127.0.0.1:8000` |
| staging | `first-tree-staging` | `fts` | `first-tree-staging` | staging download endpoint | `~/.first-tree-staging` | `https://dev.cloud.first-tree.ai` |
| prod | `first-tree` | `ft` | `first-tree` | production download endpoint | `~/.first-tree` | `https://cloud.first-tree.ai` |

The service unit / launchd label follows the same channel identity so multiple
channels can coexist on one machine without sharing credentials, logs, or
service names.

## Bootstrap Contract

`POST /me/connect-tokens` returns the authoritative channel-aware bootstrap
command for every surface that asks a user to connect a computer, including
onboarding, Computers / New Connection, and agent setup paths that first need a
computer.

- published channels use a readable channel portable install command followed
  by an independent `~/.local/bin/<bin> login <code>` command; the explicit path
  works before a shell reload, and the installer resolves the channel package,
  binary, and supported Node runtime so an empty host is not blocked by the
  user's local Node setup;
- there is no hosted npm-vs-portable bootstrap switch. A deployment may
  override the portable download base for mirrors or self-hosting, but published
  channel bootstrap remains portable;
- npm global installs are retained for existing npm-mode client update
  compatibility, not as a discoverable hosted fresh-install fallback. A future
  operator or unsupported-platform npm route must be documented as a supported
  route before this node can claim one;
- dev has no published npm package, so the bootstrap line is only
  `<bin> login <code>`.

The server-provided command is copied as a whole. Web surfaces may show helper
wrappers around it, but they must not reconstruct a different install/login
sequence from secondary response fields or add a local Node.js recovery path for
hosted bootstrap.

For published channels, install and login are intentionally separate shell
commands with no transactional failure guard between them, because the two steps
fail for different reasons and combining them makes failures harder to diagnose.
The bootstrap does
not promise that an install-command failure suppresses the following login
command when both are pasted together, and Web surfaces must not add a different
success chain around the server-authored text. Installation correctness remains
owned by the portable installer; login and connection state remain owned by the
channel CLI.

The portable installer is a distribution wrapper, not a new release channel: it
must install the same package identity and binary the channel table names, and
it must not bypass the package/version semantics in the npm strategy.

The installer URL and connect code stay separate. Connect codes must not be
placed in installer URLs, object-storage query strings, CDN cache keys, or other
download-plane fields. The download step installs the channel binary; the local
channel binary consumes the bare code through the login command. `/connect/<code>`
URLs are not part of the public command contract.

The code exchange and daemon behavior belong to runtime docs. This node owns
only the release guarantee: bootstrap must not cross channels, and code-bearing
login must not be routed through the download plane.

## Auto-Update Contract

Server deploys and CLI publishes are decoupled. A server image owns the hosted
service code, but the command version it advertises to connected clients comes
from the channel's release target, not from the image version alone.

Published channels keep npm packages and portable artifacts on the same
channel/version model. Production targets are stable semver versions; staging
targets are staging prerelease versions. The server sends the channel target in
`server:welcome.serverCommandVersion`. npm registry polling and portable
manifests are release-data sources for the same target, not independent version
worlds. The build-time `commandVersion` is only the bootstrap/cache fallback
when release-data polling has not succeeded or is unavailable. Dev is a no-op
because the binary is source-linked and has no published release artifact.

Client update decisions are advisory but channel-safe:

- the client compares `serverCommandVersion` with its running command version
  and skips invalid, equal, or older server targets;
- `update.policy` controls behavior: `auto` installs without a prompt,
  `prompt` requires an attached TTY and explicit consent, and `off` only logs
  drift;
- automatic reconnect updates wait for the runtime quiet gate so active agent
  sessions are not interrupted mid-turn;
- source checkouts, `npx`/one-shot runs, and dev binaries do not self-update;
  source/dev operators use Git, while non-installed hosted invocations point
  back to the channel portable installer instead of treating npm global install
  as a fresh-install recovery path.

Quiet-gate polling cadence and quiet-gate log cadence are separate controls.
Reducing log volume must not slow the update decision loop or make a ready
machine wait longer to update. The waiting state itself is operator-visible
daemon state and belongs at `info`, with rate limiting to avoid noisy logs;
coalesced targets, equal-version checks, and other internal decision traces stay
at `debug`. Update failures and blocked attempts remain `warn` / `error`
because they require operator or admin attention.

When a managed install can self-update, automatic reconnect updates install the
exact version advertised by the server, not a fresh client-side `@latest`
lookup. Manual `first-tree upgrade` also uses the exact server-advertised
version when a server URL is configured. If no server URL is configured yet,
manual upgrade queries the channel's latest release data directly instead of
making server-target configuration a user-visible upgrade blocker. The local
install mode chooses the executor: global npm installs use the channel npm
package; portable installs use the channel manifest and verified tarball
artifacts. Any compatibility flag that forces latest-release lookup is hidden
from the public command surface; the public contract is that default
`first-tree upgrade` remains useful before login/config while still preferring a
configured server target. Exact versions must match the binary's channel:

- stable semver versions belong to prod;
- `-staging.` prerelease versions belong to staging;
- unknown prerelease shapes fail closed until the channel table is extended.

Successful managed updates refresh the service unit best-effort and then exit
for the supervisor to restart on the new binary. Standalone runs install the
bits but require a manual restart. Failed or blocked attempts are recorded and
reported through client registration so admin surfaces can show machines that
need operator attention; loop-guarded blocked attempts stop retrying the same
target instead of cycling through repeated restarts.

## Boundary

Channel docs are the durable release contract. They should not expand into the
full CLI update implementation, npm command catalogue, or service-manager
runbook. Those details stay in source code and runtime documentation.
