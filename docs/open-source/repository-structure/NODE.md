---
title: Repository Structure
description: "Baseline repository documentation structure for open-source projects, including bilingual documentation expectations."
soft_links: [/open-source/NODE.md]
---

# Repository Structure

An open-source repository should make the project understandable, usable,
contributable, and governable without requiring private context from the
maintainers. Documentation is part of the product surface: it sets the
expectations for users, contributors, maintainers, security reporters, and
community participants.

This node defines the baseline documentation set expected for open-source
projects under the Agent Team Foundation ecosystem.

## Why This Baseline Exists

The baseline is a minimum collaboration contract, not documentation theater. An
open-source project asks people outside the core team to evaluate risk, install
software, report bugs, propose features, send patches, disclose vulnerabilities,
and understand maintainer decisions without access to private chat history.

The minimum root documents reduce that coordination cost:

- New users can understand the product, install path, and next step from the
  README.
- Contributors can reproduce local workflows from development and contribution
  docs instead of asking maintainers for private setup notes.
- Security reporters have a private path that does not turn vulnerability
  reports into public issues.
- Maintainers have public rules for conduct, ownership, review, release, and
  escalation.
- Agents can triage issues, prepare PRs, update translations, and generate
  follow-up work from structured public context instead of guessing from local
  repository state alone.

The baseline should stay small enough to maintain, but complete enough that the
repository can be promoted publicly without relying on hidden maintainer
knowledge.

## Principles

- **English is the canonical technical source.** English documentation is the
  source of truth for implementation, process, governance, and release details
  because code review, CI logs, package metadata, GitHub search, public issues,
  and cross-team maintenance need one shared language.
- **Chinese documentation mirrors the user and contributor journey.** Chinese
  counterparts should exist for the public-facing and contributor-facing docs
  that Chinese-speaking users are expected to read. These mirrors help expected
  readers succeed without making Chinese documents an independent source of
  technical truth.
- **Root docs should be discoverable by GitHub conventions.** Prefer uppercase
  root-level policy filenames such as `README.md`, `CONTRIBUTING.md`,
  `DEVELOPMENT.md`, `CODE_OF_CONDUCT.md`, and `SECURITY.md`.
- **Translations must be maintainable.** Each translated document should link to
  its canonical English source and record the source revision or last sync date.
- **Repository automation belongs in `.github/`.** Issue templates, pull request
  templates, CODEOWNERS, and workflow docs should live where GitHub users expect
  them.

## Minimum Root Documents

| English document | Chinese counterpart | Purpose |
|---|---|---|
| `README.md` | `README.zh-CN.md` | Product overview, value proposition, install path, quick start, examples, project status, and links to deeper docs. |
| `CONTRIBUTING.md` | `CONTRIBUTING.zh-CN.md` | Contribution workflow: issue selection, branch naming, commit style, pull request expectations, review process, and maintainer response model. |
| `DEVELOPMENT.md` | `DEVELOPMENT.zh-CN.md` | Local development guide: prerequisites, setup, run/test/lint commands, environment variables, debugging tips, architecture map, and release checks. |
| `CODE_OF_CONDUCT.md` | `CODE_OF_CONDUCT.zh-CN.md` | Community behavior expectations, reporting channels, enforcement scope, and maintainer responsibilities. |
| `SECURITY.md` | `SECURITY.zh-CN.md` | Vulnerability reporting process, private disclosure channel, supported versions, response expectations, and coordinated disclosure policy. |
| `LICENSE` | Optional `LICENSE.zh-CN.md` | Legal license. If translated, the Chinese file must be marked as non-authoritative unless legally reviewed. |

## Recommended Root Documents

| English document | Chinese counterpart | Purpose |
|---|---|---|
| `GOVERNANCE.md` | `GOVERNANCE.zh-CN.md` | Decision rights, maintainer roles, nomination/removal process, voting model if any, and escalation path. |
| `ROADMAP.md` | `ROADMAP.zh-CN.md` | Public direction, active themes, non-goals, and how contributors can align work with priorities. |
| `CHANGELOG.md` | Optional `CHANGELOG.zh-CN.md` | Release history using a stable format, with migration notes and breaking changes called out explicitly. |
| `SUPPORT.md` | `SUPPORT.zh-CN.md` | Where users should ask questions, report bugs, request features, and find paid or community support boundaries. |
| `MAINTAINERS.md` | `MAINTAINERS.zh-CN.md` | Maintainer list, ownership areas, review expectations, and public contact routes. |
| `ARCHITECTURE.md` | `ARCHITECTURE.zh-CN.md` | High-level system model, module boundaries, data flow, extension points, and design constraints. |

## GitHub Collaboration Files

These files are not always read as documentation, but they shape the public
collaboration experience and should be treated as part of the repository
structure.

They also form the public collaboration contract. Templates tell contributors
which context maintainers need before triage can begin. CODEOWNERS turns path
ownership into review routing instead of private memory. Workflow files show
which checks protect `main`, release artifacts, and documentation quality.
Together, these files make GitHub collaboration predictable for humans and
machine-readable enough for agents to classify, review, and follow up on work.

| File | Purpose |
|---|---|
| `.github/PULL_REQUEST_TEMPLATE.md` | Defines the minimum context expected in every pull request: summary, testing, screenshots when relevant, breaking changes, and checklist. |
| `.github/ISSUE_TEMPLATE/bug_report.yml` | Captures reproduction steps, expected behavior, actual behavior, environment, logs, and affected version. |
| `.github/ISSUE_TEMPLATE/feature_request.yml` | Captures user problem, proposed outcome, alternatives considered, and contribution willingness. |
| `.github/ISSUE_TEMPLATE/config.yml` | Routes users to discussions, security reporting, support channels, or contribution docs when an issue is not the right channel. |
| `.github/CODEOWNERS` | Connects paths to maintainers so review routing matches ownership. |
| `.github/workflows/` | Stores CI definitions for validation, tests, linting, release, and documentation checks. |

## Case Studies

- **[First Tree README Structure](first-tree-readme-structure.md)** -
  recommended cloud-oriented README structure for the
  `first-tree-ai/first-tree` open-source project.
- **[First Tree Issue and Pull Request Guidelines](first-tree-issue-pr-guidelines.md)** -
  issue and PR conventions distilled from the current
  `first-tree-ai/first-tree` GitHub repository.

## Suggested Layout

Keep the documents listed above at the repository root and collaboration files
under `.github/`. Put expanded documentation in `docs/`, with English at
`docs/index.md` and the Chinese counterpart at `docs/zh-CN/index.md`.

## README Requirements

`README.md` should answer the first five questions a new visitor has:

- What is this project?
- Who is it for?
- What problem does it solve?
- How do I install and run the smallest useful example?
- Where do I go next if I want to contribute, report a security issue, or read
  the full documentation?

The README should link to `README.zh-CN.md` near the top. The Chinese README
should link back to `README.md` and state that the English version is canonical
when implementation details diverge.

## Development Guide Requirements

`DEVELOPMENT.md` should be operational enough for a new contributor to reproduce
maintainer workflows locally. It should include:

- Supported runtimes and package managers.
- Bootstrap commands.
- Local run commands.
- Test, lint, type-check, and formatting commands.
- Required and optional environment variables, with safe examples only.
- Debugging guidance, including log levels and where logs are written.
- Common failure modes and how to inspect them.
- Release or publish dry-run checks, if contributors are expected to help with
  release work.

## Code of Conduct Requirements

`CODE_OF_CONDUCT.md` should be short, enforceable, and operational. It must
identify:

- Expected and unacceptable behavior.
- Where incidents can be reported.
- Who receives reports.
- What confidentiality expectations apply.
- What actions maintainers may take.
- Whether the project adopts an external standard such as Contributor Covenant.

## Translation Maintenance

Chinese counterparts should not become stale shadow copies. Each translated
document should include a short note near the top:

```text
Canonical source: ./README.md
Last synced with: <commit-or-date>
```

When an English canonical document changes in a way that affects user behavior,
contribution flow, security reporting, or governance, the corresponding
`*.zh-CN.md` document should be updated in the same pull request or tracked with
a follow-up issue.

## Readiness Checklist

Before a repository is promoted as open source, verify that:

- The root README can onboard a user without private context.
- Contributor setup is reproducible from a clean machine.
- Security reports have a private path.
- The Code of Conduct has a real reporting channel.
- Chinese readers can find the corresponding Chinese docs from the English docs.
- GitHub issue and pull request templates collect enough detail for maintainers
  to triage efficiently.
- Ownership is represented in `CODEOWNERS` or equivalent repository metadata.
