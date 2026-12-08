---
title: First Tree README Structure
description: "Recommended hosted-path-first README structure for the first-tree-ai/first-tree open-source project."
soft_links: [/open-source/repository-structure/NODE.md]
---

# First Tree README Structure

This document recommends a hosted-path-first README structure for
[`first-tree-ai/first-tree`](https://github.com/first-tree-ai/first-tree).
The repository is open source, and its main user path runs on the hosted
First Tree service.

## README Goal

The README serves three readers, in this order:

- Users who want to run First Tree: it shows the hosted workflow, how to
  connect a computer, how to start the first agent work loop, and where to go
  next.
- Readers inspecting the open-source project: it states what the repository
  contains and how to contribute.
- Contributors and operators: local development, self-hosting, and
  architecture details stay discoverable but secondary.

## Why Hosted Path First

The shortest path to a working agent loop is the hosted service, not a local
operator setup. Readers reach a working path before they are asked to
understand server deployment, database migrations, Docker images, or release
topology.

Leading with self-hosting would frame the project as infrastructure to operate
before the reader has seen the product loop work: shared team context,
connected computers, agents, GitHub review, and durable context updates.

Self-hosting is not hidden. It is discoverable through deployment or
development docs, with clear audience, prerequisites, and support boundary.
The root README does not present operator setup as the day-one path.

The public repository still exposes the CLI, source code, docs, templates,
skills, release rules, and contribution path so anyone can inspect and extend
the system.

## Recommended Structure

Use this order for the root `README.md`:

1. Project title, language switch, and status badges if available.
2. One-sentence description of what First Tree does.
3. Short summary of team context, agents, and shared work loops.
4. Hosted entry link: sign in to hosted First Tree.
5. Quickstart for hosted onboarding:
   - create a team
   - connect a computer
   - install the CLI
   - log in
   - start the first agent work
6. Core workflow:
   - Context Tree
   - cloud workspace
   - local computer or agent runtime
   - GitHub and review loop
7. CLI install and minimal commands needed for cloud onboarding.
8. What is open source:
   - CLI
   - templates
   - shared packages
   - runtime pieces
   - docs
   - skills
9. Documentation index:
   - quickstart
   - CLI reference
   - development
   - troubleshooting
   - contribution
10. Contributor path: local development and pull request workflow.
11. Self-hosting or deployment note as advanced or optional, linking out
    instead of making it a main path.
12. Support, security, and license.

## Section Guidance

### Title, Language, And Status

Keep the top of the README predictable for GitHub readers. The project name
should be the first heading. Language links and status badges can follow, but
they should not push the description or hosted entry link far below the first
viewport.

Language links should make English the canonical technical source and link to a
Chinese counterpart when it exists.

### Description

The first sentence should describe First Tree as the hosted workspace or cloud
service that helps teams run context-grounded agent work. It should avoid
opening with package internals, local server setup, or repository topology.

The summary should stay short and specific:

- teams maintain shared Context Tree memory
- agents work from that shared context
- work remains visible in the cloud workspace
- reviewed outcomes can feed back into durable team context

### Hosted Entry Link

The first action points to the hosted service, such as signing in at the
official First Tree cloud URL, as the default route rather than one option
among several equivalent deployment paths.

Example wording:

```text
Start with hosted First Tree: https://first-tree.ai
```

### Hosted Quickstart

The quickstart should model the shortest successful hosted onboarding path.
Keep it user-facing and sequential:

1. Sign in to hosted First Tree.
2. Create or join a team.
3. Connect a computer from the cloud setup flow.
4. Run the exact server-provided bootstrap command shown by the cloud setup
   flow.
5. Start the first agent-backed work item.

Commands should appear only where they help the hosted flow. The install block
should be small and should not reconstruct the server-authored command. It
should state the hosted boundary: the server-authored bootstrap presents a
readable channel-correct portable install command followed by an independent
full-path channel login command. The two commands intentionally provide no
shell-level transaction protection, so a failure in the install command does
not guarantee that a pasted login command will be suppressed. The README may
show a shape like this, while directing users to copy the exact command from
First Tree Cloud:

```bash
<server-provided portable bootstrap command>
~/.local/bin/first-tree status
```

The README can link to a full quickstart for screenshots, troubleshooting,
platform-specific notes, and expanded CLI details.

### Core Workflow

Explain the system as a loop rather than as a deployment stack:

```text
Context Tree -> cloud workspace -> local computer / agent runtime
-> GitHub and human review -> durable context update
```

This makes the product model understandable without turning the README into an
architecture document. The detailed architecture should live in deeper docs.

### CLI Section

The CLI section should focus on cloud onboarding and day-one checks. Include
only commands a hosted user needs immediately:

```text
first-tree login <token>
first-tree status
first-tree doctor
first-tree logout
first-tree --help
```

Full namespace lists, environment variables, daemon operations, and tree
automation should be linked to CLI reference docs.

### Open-Source Scope

The README should clarify what the public repository contains so users and
contributors understand the relationship between the hosted service and the
open-source code. Useful categories include:

- published CLI
- shared schemas, types, and configuration packages
- client SDK or runtime pieces
- web workspace code when available in the repository
- documentation and templates
- shipped skills or agent-facing payloads

This section should not imply that normal onboarding requires operating the
entire stack locally.

### Documentation Index

The documentation index should send readers to task-oriented documents:

- Quickstart for hosted onboarding.
- CLI reference for commands and environment variables.
- Troubleshooting for install, login, daemon, runtime, and platform failures.
- Development guide for contributors.
- Contribution guide for issues, branches, commits, pull requests, and review.
- Security policy for vulnerability reports.

Keep this section compact. The README should route readers to the right next
document instead of duplicating those documents. Support and security links
should be easy to find without competing with the hosted entry link.

### Contributor Path

Contributor setup belongs after user-facing onboarding and documentation links.
It should include the minimum local development commands and point to deeper
development docs for package boundaries, environment variables, tests,
debugging, and release checks.

This placement signals that local development is important for contributors,
but not required for trying First Tree as a user.

### Self-Hosting Note

If self-hosting or deployment is supported, present it as an advanced,
operator-oriented path. The README should link to deployment docs and state the
expected audience, prerequisites, and support boundary at a high level.

Avoid putting Docker, database, migration, or server bootstrap commands in the
main quickstart.
