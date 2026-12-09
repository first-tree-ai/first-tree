---
title: Portable Node Distribution
description: "Portable Node distribution design for users who do not have Node.js installed locally."
soft_links:
  - /system/distribution/cicd.md
  - /system/distribution/npm-version-strategy.md
  - /system/cloud/release/channels-and-updates.md
  - /system/cloud/onboarding.md
---

# Portable Node Distribution

## Decision

First Tree provides a portable Node distribution for published channels so a
user can install and run the CLI without first installing Node.js. The portable
path is the hosted prod/staging public bootstrap path for new computer
connections. Existing npm-mode clients remain update-compatible, but npm global
install is not a supported hosted fresh-install fallback or operator path unless
a discoverable operator / unsupported-platform route is explicitly documented.
Hosted bootstrap is not selected by a server-side npm-vs-portable feature
switch; published channels install through their channel portable installer.

Portable artifacts share the same channel and version semantics as npm
packages. Production uses stable semver versions; staging uses staging
prerelease versions. The server advertises a channel-correct target version,
and the client chooses the update executor from its local install mode: npm
installs use the channel npm package, while portable installs use the channel
manifest and tarball artifacts.

## Rationale

Requiring users to install Node.js before connecting a computer adds friction to
the first-run path and creates an avoidable failure mode for users who do not
already have a compatible runtime. A portable distribution makes the default
path self-contained while preserving npm-mode update compatibility for existing
installs that already depend on global npm tooling.

The portable path must not create an independent version world. Keeping npm and
portable artifacts on one channel/version model lets onboarding, server
advertised versions, release notes, and update policy speak about one target
version even when the local executor differs.

## Distribution Plane

Portable release assets are distributed through AWS S3 and CloudFront. The S3
bucket is a private origin; CloudFront is the public download endpoint. Published
channel prefixes stay isolated from each other, including their installer entry
points, latest manifests, and versioned release assets.

Versioned release artifacts are immutable. Tarballs, per-version manifests, and
SHA256SUMS live under version-specific paths and are not overwritten after
publication. The channel installer and latest manifest are short-cache mutable
entry points that select an immutable version.

The first release integrity boundary is SHA256SUMS verification. The installer
downloads the selected manifest and tarball, verifies the tarball checksum, and
only then installs or switches the local version. SHA256SUMS is an
integrity/corruption check for artifacts selected from the channel manifest; it
does not stand in as an independent authenticity proof. Authenticity for the
first release relies on the release authority, private S3 origin, CloudFront
origin access control, and CI-controlled publication path. Artifact signatures
may be added later, but they are not required for the first portable release.

## Runtime Upgrade Policy

The bundled Node.js runtime is part of the portable release artifact, not a
host prerequisite. The release process owns the selected Node.js major line and
resolves the newest patch in that line when an artifact is built. Portable users
receive Node.js patch fixes only when a new First Tree portable release is cut;
a high-impact Node.js advisory affecting the bundled line is therefore itself a
reason to cut a First Tree release.

When applying this policy, use this node's `owners` frontmatter as the review
and ownership anchor; a bundled-major bump starts at the release-default bundled
Node line and the portable smoke CI pin, which must move together.

The bundled major moves when the current line approaches end of life, when a
First Tree dependency or feature requires a newer runtime, or when a security
fix requires leaving the current line. Cross-major portable updates are allowed:
the updater can run on the old bundled runtime while it downloads, verifies,
extracts, and switches to an artifact that contains a newer bundled runtime.
The new runtime is picked up after the shim switch and service restart, so
release verification must keep a cross-major handover check before the first
real bump to a new major line.

npm global installs remain outside the portable runtime path. They use the
operator's system Node.js and self-update cannot replace that runtime. When a
target npm package requires a newer Node.js than the running process provides,
the correct user path is to upgrade system Node.js or migrate to the portable
installer.

## Platform Boundary

The first supported portable artifact matrix is:

- macOS arm64
- macOS x64
- Linux arm64
- Linux x64

Windows is not permanently excluded, but the first portable release does not
commit to Windows validation or support. Linux support targets glibc-based
systems first; musl/Alpine support is deferred until it can be tested and
documented explicitly.

This platform boundary is not backfilled by an implicit npm fresh-install
fallback. Until a separate supported route is documented, hosted fresh computer
connection is promised only for the portable matrix above; existing npm-mode
update compatibility does not create a public onboarding route for Windows,
musl/Alpine, or other unsupported portable targets.

## Installation Constraints

The portable installer creates channel-aware shims and keeps the existing
channel homes unchanged: production remains under `~/.first-tree`, staging
under `~/.first-tree-staging`, and dev under `~/.first-tree-dev`.

Hosted bootstrap commands present the channel installer and the full-path
channel binary login from `~/.local/bin` as two independent readable commands.
The login command must work before the user's current shell has reloaded PATH,
so the public command contract does not depend on an interactive shell picking
up the shim directory immediately. The two commands intentionally provide no
shell-level transaction protection between installation and login.

The installer is also the universal recovery entrypoint for a disconnected
published-channel client. It must be safe to rerun from fresh installs, healthy
installs, older portable versions, stopped daemons, logged-out clients, and
uninstall residue, converging on the channel's advertised portable version
without deleting workspaces, agent data, or still-valid credentials. When valid
credentials remain, the rerun refreshes or restarts the supervised daemon as
needed so it runs through the repaired channel shim; when credentials are
missing, installation still succeeds and the follow-up local login owns
re-authentication and daemon start.

Installer recovery succeeds only when the installer completes its download,
artifact verification, installation, and channel-shim switch. The public
bootstrap does not make that success a shell-enforced precondition for running
the separate login command, so a connection reported by the Web does not prove
that installation succeeded: with an older channel shim on the machine, a failed
install can still be followed by a successful login. No signal reports the
installation result today, and the exit code of a piped install does not reliably
prove installation succeeded.

PATH bootstrap is allowed for user convenience, but it must be conservative and
idempotent. The installer may automatically update bash, zsh, or POSIX sh
startup files when the shim directory is not already on PATH, using a marked
block so repeated installs do not duplicate entries and future uninstall or
repair code can identify the managed section. Other shells receive explicit
manual instructions until they are intentionally supported.

Portable shims must win over stale npm-global binaries for the same channel in
the repaired shell environment. The recovery path may remove package-manager
temporary residue for First Tree's own npm package when that residue would
otherwise keep repeated installs or updates wedged, but it must not treat npm as
the default public install mechanism.

The daemon service must not depend on a user's interactive shell startup files.
Service units and launchd plists point at stable channel shims or explicit
runtime paths so supervised daemon restarts work even when shell PATH differs
from an interactive terminal.

## Token Boundary

The connect token belongs to the local CLI login flow, not to the download
plane. Bootstrap commands must not put connect tokens in installer URLs, S3 or
CloudFront query strings, or any other value that CDN, proxy, or object-storage
logs would record.

The default bootstrap shape separates installation from login into two
independent commands: the token-free installer command downloads and installs
the channel CLI, while the local channel binary consumes the connect token
through the existing login path. More private token entry methods can be added
later, but the download plane must remain token-free.
