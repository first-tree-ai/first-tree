---
title: First Tree Issue and Pull Request Guidelines
description: "Issue and pull request conventions distilled from the first-tree-ai/first-tree repository."
soft_links: [/open-source/repository-structure/NODE.md]
---

# First Tree Issue and Pull Request Guidelines

This document records the issue and pull request conventions currently used by
[`first-tree-ai/first-tree`](https://github.com/first-tree-ai/first-tree).
It is a repository-specific reference for open-source collaboration hygiene and
can also be used as a baseline when preparing other Agent Team Foundation
repositories.

Primary source files:

- [`.github/ISSUE_TEMPLATE/bug_report.md`](https://github.com/first-tree-ai/first-tree/blob/main/.github/ISSUE_TEMPLATE/bug_report.md)
- [`.github/ISSUE_TEMPLATE/feature_request.md`](https://github.com/first-tree-ai/first-tree/blob/main/.github/ISSUE_TEMPLATE/feature_request.md)
- [`.github/ISSUE_TEMPLATE/config.yml`](https://github.com/first-tree-ai/first-tree/blob/main/.github/ISSUE_TEMPLATE/config.yml)
- [`.github/PULL_REQUEST_TEMPLATE.md`](https://github.com/first-tree-ai/first-tree/blob/main/.github/PULL_REQUEST_TEMPLATE.md)
- [`CONTRIBUTING.md`](https://github.com/first-tree-ai/first-tree/blob/main/CONTRIBUTING.md)
- [`SUPPORT.md`](https://github.com/first-tree-ai/first-tree/blob/main/SUPPORT.md)
- [`SECURITY.md`](https://github.com/first-tree-ai/first-tree/blob/main/SECURITY.md)
- [`.github/CODEOWNERS`](https://github.com/first-tree-ai/first-tree/blob/main/.github/CODEOWNERS)

## Why Structured Collaboration

Issue and PR structure is not only for human readability. In an agentic
open-source workflow, structured public artifacts let maintainers and agents
work independently without repeatedly asking for private context.

Good issue fields make failures reproducible: surface area, version, install
method, operating system, commands, logs, expected behavior, and actual behavior
let a maintainer or agent recreate the problem, decide whether it belongs to
CLI, server, web, docs, skills, packaging, or security routing, and prepare the
next useful action.

Good PR fields make review risk visible: summary, validation, changed surface,
linked issue, docs impact, migration notes, screenshots, and follow-up work let
reviewers classify blast radius before reading every file. They also help
agents generate review checklists, update companion docs, and create follow-up
issues when a change intentionally leaves work outside the PR.

The goal is to reduce coordination latency. A well-structured GitHub artifact
should answer what happened, why it matters, how to validate it, who should
review it, and what remains after merge.

## Issue Policy

Issues are accepted for bugs, feature requests, and usage questions, but
security-sensitive reports must not be filed publicly.

The repository currently enables blank issues, while also offering two explicit
Markdown templates:

- Bug report: for reproducible problems in the CLI, runtime, or docs.
- Feature request: for proposed improvements to CLI behavior, documentation, or
  shipped workflow shape.

The issue template config routes support-oriented users to `SUPPORT.md`, which
then separates usage questions, bugs, and security-sensitive reports.

## Bug Report Requirements

A bug report should provide enough context for a maintainer or agent to
reproduce and triage the failure without private follow-up. Required fields:

- Summary: one or two sentences describing the failure.
- Surface area: the affected part of the project, such as `first-tree tree`,
  docs, packaging, or CI.
- Environment: version or commit, install method, and operating system.
- Reproduction: minimal ordered steps when possible.
- Expected behavior: what should have happened.
- Actual behavior: what happened instead.
- Additional context: logs, screenshots, related links, or affected commands.

From `CONTRIBUTING.md` and `SUPPORT.md`, useful reports should also include:

- CLI, server, or web version details, such as `first-tree --version`, Docker
  image tag, commit hash, or browser.
- Whether the user is running the published package or a source checkout.
- The exact command path and output when the issue is command-related.
- Structured logs where available, using the repository observability guide.

Bug issue titles should use the template prefix:

```text
[Bug] <short problem statement>
```

Observed repository practice also commonly uses Conventional Commit style
titles for technical work items:

```text
fix(server): skip auto-archive for human-owned chats
test(web): add ChatView-level dom-render tests
refactor(tree): stop generating tree-side AGENTS.md / CLAUDE.md
```

## Feature Request Requirements

A feature request should frame the user or maintainer problem before proposing a
solution. Required fields:

- Problem: the user, contributor, maintainer, or operational pain being solved.
- Proposed direction: the desired behavior or implementation direction.
- Surface area: likely affected area, such as `first-tree tree`, skill topology,
  docs, onboarding, packaging, or CI.
- Additional context: proposal links, old-branch examples, migration concerns,
  related issues, or compatibility notes.

Feature issue titles should use the template prefix:

```text
[Feature] <short requested outcome>
```

For implementation-tracked feature work, the repository also uses Conventional
Commit style issue titles such as:

```text
feat(tree): manage tree-side git pre-push hook via CLI
feat(web): per-type resource editors + edit
```

## Question and Support Issues

Blank issues are currently enabled, so questions can still be opened as issues.
They should be framed clearly as support or usage questions and include:

- The command path or product surface involved.
- Whether the user is on a released package, Docker image, source checkout, or
  browser-based surface.
- The relevant version, commit, or browser.
- The exact confusion, output, or failure mode.

If GitHub Discussions are available, usage questions and onboarding confusion
should prefer Discussions over issues. Security reports must follow
`SECURITY.md` instead.

## Security Issue Rule

Security-sensitive reports are explicitly excluded from public issues,
discussions, PR comments, and public summaries. Reports should use GitHub
Private Vulnerability Reporting when available, with email as the fallback path.

Private reports should include:

- Affected command or package surface.
- Impacted version or commit.
- Prerequisites and expected impact.
- Reproduction notes suitable for private validation.
- Suggested remediation or patch direction, if available.

Maintainers state a 3-calendar-day acknowledgement expectation for private
vulnerability reports.

## Pull Request Policy

Pull requests should explain the change, prove it was validated, and identify
the affected surface area. The PR template currently requires four sections:

- Summary.
- Validation.
- Change Surface.
- Notes.

The repository's contribution guide adds branch, commit, testing, docs, and
release constraints. Every PR targeting `main` requires approval from at least
one code owner listed in `.github/CODEOWNERS`.

## Contributor Licensing

Every human commit author on a First Tree pull request must be covered by a
Contributor License Agreement before the change can merge. Individual
contributors accept the current ICLA through the explicit pull-request signing
flow published in the contributor guide. Contributors acting for an
organization may instead be covered by a CCLA, but only after the Foundation
has verified an authorized signatory and the GitHub usernames designated by
that organization. Automated bot accounts may be exempted.

The CLA preserves contributor ownership while giving the Foundation the
copyright and patent rights, including relicensing latitude, needed to operate
an open-source project and its hosted or commercial distributions. Keeping the
individual flow inside the pull request reduces contribution friction without
weakening the separate authority check required for corporate coverage.

Agreement terms and acceptance records are versioned together. Publishing a
new agreement version must not change the terms referenced by existing
signatures, and historical signature evidence must remain auditable. The
signature ledger is separate from the protected source branch: it is writable
by the signing automation, is not a source-delivery path, and must preserve its
history.

Automation with write-capable repository credentials must execute only trusted
base-repository code. It must not check out or run contributor-controlled pull
request code while processing signatures.

## PR Summary Requirements

The Summary section should answer:

- What changed?
- Why does it matter?

The summary should be concrete enough for maintainers to classify risk without
reading every changed file first. If a PR resolves an issue, link the issue in
the PR body.

## PR Validation Requirements

Before opening a PR, contributors are expected to run:

```bash
pnpm check
pnpm typecheck
pnpm test
```

The PR template exposes those checks as explicit checkboxes. A PR should either
check them off or explain why a check was not run. `CONTRIBUTING.md` states that
all three must be green locally before opening a PR.

## PR Change Surface Requirements

The PR template asks contributors to mark every affected surface:

- `apps/cli` public CLI or help output.
- Tree onboarding, binding, or inspection behavior.
- Shipped or planned skill topology.
- Docs or contributor-facing repository metadata.
- CI, packaging, or release plumbing.

This section is important because `first-tree` spans CLI, server, web, shipped
skills, repository metadata, packaging, and release behavior. Surface tagging
helps reviewers route the PR and decide which tests or docs are required.

## PR Notes Requirements

The Notes section should call out:

- Package or install behavior changes.
- Docs or tests updated to match the code change.
- Follow-up work that is intentionally left out of the PR.

When a change affects the command surface, `docs/cli-reference.md` must be
updated in the same PR. Version numbers in `package.json` files must not be
edited manually because CI handles release version bumps.

## Branch and Commit Rules

Branches should use one of these prefixes:

```text
feat/*
fix/*
refactor/*
test/*
docs/*
chore/*
```

Commit messages should follow Conventional Commits:

```text
feat: add a new capability
fix: correct a user-visible defect
refactor: restructure without behavior change
test: add or update test coverage
docs: update documentation
chore: maintain repository plumbing
```

Observed PR titles commonly use the same style with scopes:

```text
fix(web): stop tailwind-merge eating button text colors at sm/xs
refactor(skills): retire first-tree-cloud, absorb canonical rules into first-tree
feat(client): unify agent briefing in AGENTS.md + CLAUDE.md symlink
```

## GitHub Language Rule

`CONTRIBUTING.md` states that GitHub-facing collaboration should use English:
code, comments, commits, PRs, issues, branch names, and CI logs. This is stricter
than the context-tree workspace convention, where user-facing conversation may
use Chinese but code and technical artifacts remain English.

The reason is operational consistency. Public GitHub collaboration needs one
searchable review language across repository history, CI and error logs,
package metadata, branch names, commit messages, CODEOWNERS review routing, and
cross-team maintenance. English also gives agents a single canonical language
for issue triage, PR summaries, test failure interpretation, and follow-up
generation.

For this specific source repository, public issue and PR titles/bodies should be
English unless maintainers deliberately introduce bilingual templates.
