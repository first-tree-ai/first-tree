---
schemaVersion: 1
title: "First Tree knowledge base"
description: "First Tree product decisions, system architecture and contracts, open-source repository rules, and user, operator, and contributor guides, maintained as a Context Tree next to the code."
---

# First Tree knowledge base

First Tree is the open-source system for durable team context and human-agent
collaboration. This directory is First Tree's Context Tree: the canonical home
for its durable decisions, contracts, and guides. New readers start with the
[Quickstart](quickstart.md) and the
[development guide](https://github.com/first-tree-ai/first-tree/blob/main/DEVELOPMENT.md).

## Domains

- **[product/](product/NODE.md)** — Product work loop, work model, surfaces,
  and durable product principles.
- **[system/](system/NODE.md)** — CLI, Cloud, runtime, context management,
  distribution, and system-wide architecture.
- **[open-source/](open-source/NODE.md)** — The public repository, what is
  published, repository structure, and contribution rules.
- **[development/](development/NODE.md)** — Contributor guides: routes and
  auth, local isolation, GitHub App, onboarding kickoff, runtime policy.
- **[migration/](migration/NODE.md)** — Upgrade guides between major versions.
- **[troubleshooting/](troubleshooting/NODE.md)** — Environment-specific
  problems and fixes.

## Guides

- **[quickstart.md](quickstart.md)** — From a new account to a working chat
  with the first agent.
- **[onboarding-guide.md](onboarding-guide.md)** — Bringing a new human or
  agent member online.
- **[cli-reference.md](cli-reference.md)** — The full `first-tree` command
  surface.
- **[context-integration.md](context-integration.md)** — Using authorized
  Context Trees from an existing Claude Code or Codex session.
- **[self-hosting.md](self-hosting.md)** — Running your own First Tree server
  and moving your data to it.
- **[observability.md](observability.md)** — Logs and opt-in tracing.
- **[oidc-sso-guide.md](oidc-sso-guide.md)** — OIDC single sign-on for private
  deployments.

## Constraints

- When a change alters a documented behavior, contract, or procedure, update
  the affected page in the same pull request. Code is the ground truth when a
  page and the code disagree; fix the page from source evidence.
- State current truth in the present tense. Delivery history and PR
  references stay in Git and pull requests.
- Every directory has a `NODE.md` index and every page has `title` and
  `description` frontmatter; cross-domain relationships use `soft_links`.
- This repository is public: product strategy, go-to-market, customer, and
  private team context never go here.
