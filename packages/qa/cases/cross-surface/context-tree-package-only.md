---
id: context-tree-package-only
description: Validate that the packaged context-tree CLI is the only Context Tree path for Team-bound, unbound, and former Local Agents.
areas: [cross-surface]
surfaces: [cli, client, server]
---

# Context Tree package as the only implementation

Product tests own source resolution, Skill pruning, briefing text, and the
login/doctor reports. This case covers the installed artifact against a live
server; adding it does not claim a live QA run.

Use an isolated account home, npm prefix, First Tree channel home, disposable
GitHub tree repository, and human-authorized provider credentials. Build and
globally install the candidate CLI artifact.

1. Leave `context_tree.repository` unset and log in. Login writes the
   `context-tree` shim and connects no workspace; `doctor` reports the bundled
   CLI version and "Team Context Tree binding per Agent".
2. Bind the Team Context Tree to the disposable GitHub repository on a
   non-default branch. Start a Claude Code session and a Codex session. Each
   workspace gets the packaged `context-tree-*` Skills, a `.context-tree.json`
   declaring that repository and the binding branch, and a briefing naming the
   repository. `context-tree-read` resolves the tree; no `first-tree-read`,
   `first-tree-write`, `first-tree-seed`, `context-tree-review`, or
   `context-tree-audit` Skill is present.
3. Upgrade a workspace created by the previous release that had a remote
   `context-tree/` clone and a `.first-tree/workspace.json` manifest. The next
   session starts, prunes the retired Skills, removes the manifest, and leaves
   the old clone directory untouched.
4. Upgrade an unbound Agent that used Agent-private Local Context. Its session
   starts without a tree, `local-context/` stays on disk, and `doctor` lists it
   as leftover with the migration pointer.
5. Bind a GitLab repository instead. Sessions start without a tree and the
   daemon log names the unsupported binding.
6. Point the binding at a tree created by an earlier First Tree release. The
   Agent reports that the tree needs the `context-tree-migrate` Skill instead
   of editing it by hand.
7. Run `first-tree tree verify` and `first-tree context status`: both exit 1
   with the pointer to `context-tree` and `context-tree-migrate`.
