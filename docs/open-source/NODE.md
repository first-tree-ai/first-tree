---
title: Open Source
description: "The public first-tree repository: what is published, repository boundary, contribution rules, and why the code is open."
soft_links: [/system/context-management/NODE.md, /system/cloud/NODE.md, /system/distribution/NODE.md]
---

# Open Source

First Tree — the Context Tree, the agent messaging and collaboration
infrastructure, the CLI, and the Cloud server and Web workspace — is developed
in the open.

**Domain:** agent-team.foundation
**GitHub:** github.com/agent-team-foundation

## Why Open Source

An agent team depends on shared infrastructure, shared protocols, and shared
operating norms. Teams need to inspect, adapt, and automate the way humans and
agents coordinate work, so this layer is open rather than proprietary.

Open source serves three purposes:

- **Open standard.** The Context Tree, messaging model, identity model, and
  agent workflow conventions are implementable outside one vendor's private
  product boundary. Public specs, code, templates, and CLI behavior make the
  method portable.
- **Shared primitives.** Teams that use the same primitives report edge cases,
  publish patterns, and contribute integrations back into one codebase.
- **Trust.** First Tree Cloud asks users to trust it with team context and
  agent workflows. Public code, docs, skills, and release automation let anyone
  inspect what the hosted service runs instead of treating it as a black box.

## What Is Published

- The Context Tree specification and CLI
- The agent messaging protocol and its server implementation
- The current `first-tree` implementation surfaces: CLI, server, web workspace,
  shared packages, Docker image definition, CI/CD, npm publishing automation,
  docs, templates, and shipped skills

## Repo Structure

`first-tree-ai/first-tree` is the primary open-source repository. It
contains the CLI, server, web workspace, shared packages, repository workflows,
Docker image definition, npm publishing path, docs (including this Context
Tree under `docs/`), and shipped agent-facing assets.

| Repo or reference | Current role | User action | npm |
|---|---|---|---|
| `first-tree` | Primary repo: CLI, server, web workspace, shared packages, Docker, CI/CD, npm release automation, docs, templates, and skills. | Install the CLI, use the hosted service, inspect the source, or contribute. | [first-tree](https://www.npmjs.com/package/first-tree), [first-tree-staging](https://www.npmjs.com/package/first-tree-staging) |
| `first-tree-hub` | Historical name reference. It is not the current repository boundary unless a new repository decision updates this node. | Use only when reading older references or legacy naming guards. | Historical package references only. |

### Why this shape

- **One public repository boundary reduces confusion.** Contributors do not
  have to infer whether the CLI, server, web workspace, shared packages, Docker
  image, and release workflows belong to different projects.
- **CI/CD and release semantics stay coherent.** The `first-tree` repository
  validates and publishes the surfaces that must move together: CLI behavior,
  server compatibility, shared types, web behavior, Docker image, and npm
  packages.
- **Service splits require explicit decisions.** If a storage service, hub
  service, or other deployment unit becomes a separate repository, the split
  is recorded here as a new decision.

See [system/context-management/](../system/context-management/NODE.md) for
Context Tree management, CLI, framework, and template details.

See [repository-structure/](repository-structure/NODE.md) for the baseline
documentation structure expected from the repository, including README,
development, Code of Conduct, security, governance, and bilingual Chinese
documentation counterparts.

See [system/distribution/cicd.md](../system/distribution/cicd.md) for the CI/CD
design, including merge gates, artifact validation, Docker deployment, and npm
release automation.

See [system/distribution/npm-version-strategy.md](../system/distribution/npm-version-strategy.md)
for npm package identity, versioning, and release channels.

## Breeze + Gardener As One Product Boundary

Breeze and Gardener are presented as one product because both operate on the
same GitHub event stream and share identity. Breeze handles GitHub notification
management, batch automation, and human escalation; Gardener provides the
review logic as a rule set that agents follow. Splitting them in the public
surface would force users to learn two names for one workflow. See
[system/cloud/github/breeze.md](../system/cloud/github/breeze.md) for the
delivery surface and [system/cloud/NODE.md](../system/cloud/NODE.md) for the
messaging infrastructure it depends on.

## Contribution Discipline

The public project must be understandable without private context, so outside
contributors, maintainers, and agents can collaborate on it directly.

- Public issues and PRs carry enough context for a maintainer or agent to
  reproduce, route, review, and close the work without private follow-up.
- Work is broken into externally understandable issues, including
  `good first issue` items that are small, useful, and self-contained.
- The README keeps the hosted path, source scope, local development, and
  self-hosting discoverable.
- Infrastructure work steadily removes onboarding, CI, release, documentation,
  and contribution friction.

Issue, PR, CLA, and review rules live in
[first-tree-issue-pr-guidelines.md](repository-structure/first-tree-issue-pr-guidelines.md).
