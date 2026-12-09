---
id: context-tree-create-from-context-page
description: Validate that a Team admin can create the Team's Context Tree from the Context page against real GitHub, that GitHub App install and permission gaps resume by themselves, and that the Team's Agent is asked to open the first-content pull request.
areas: [cross-surface]
surfaces: [web, server, github, client]
---

# Create Context Tree From The Context Page

## Goal

Confirm that the admin-only "Create Context Tree" entry on the Context page
creates a private tree repo through `POST /orgs/:orgId/context-tree/initialize`
against real GitHub, binds it to the Team, and hands a first-content task to the
Team's Agent. Deterministic state, copy, and request shapes are covered by the
Web product tests; this case covers what only a live GitHub App and a live Agent
can show.

## Preconditions

- A self-hosted Server running the build under test with a real GitHub App
  configured (slug, app id, private key, webhook delivery reaching the Server).
- Throwaway Teams with no Context Tree bound. One admin and one member account.
- At least one throwaway GitHub organization and one personal GitHub account
  the operator controls, so both installation shapes can be tried.
- A connected Agent in the Team, ideally assigned as the Team Agent, with the
  `context-tree-*` Skills available.

## Operate And Observe

- As the member, open Context: there must be no create button, only the
  "ask an admin" copy.
- As the admin with no installation: click Create Context Tree. The Settings →
  GitHub connect panel appears inline. Install the App on the organization
  (new tab), connect it in the panel, and confirm the tree is created without a
  second click. Repeat once with popups blocked: the full-page redirect must
  return to `/context` and the flow must continue after connecting.
- With an installation that lacks Administration, Contents, or Workflows write:
  the page names the missing permissions and links to the installation page.
  Accept the updated permissions on GitHub and confirm creation resumes after
  the installation webhook lands.
- With a personal-account installation: confirm the repo is created under that
  account when the admin's own GitHub sign-in matches it, and that a mismatched
  or expired GitHub sign-in shows the personal-account copy with a path to
  account settings rather than a raw server message.
- After success: the notice links to the new private repo, the repo contains
  `NODE.md` and the validation workflow, and the Team's binding points at it.
- The notice names the Agent and how it was picked. Open the task: the Agent
  reads the Team's registered code repos, uses context-tree-write, and opens a
  pull request on the tree repo instead of pushing to `main`.
- Remove every Agent from a throwaway Team and create again: the tree is still
  created and the notice explains that no Agent is available.

## Evidence

Record the build SHA, the Team ids, the installation account type, screenshots
of each state, the created repo URL, the Server log events
`context_tree.initialize.*` for each attempt, and the pull request URL the Agent
opened.

## Limitations

The Agent's ability to push a branch to the tree repo depends on its own GitHub
credentials on its Computer; a failure there is an Agent setup issue, not this
flow's.
