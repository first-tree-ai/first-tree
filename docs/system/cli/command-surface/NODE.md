---
title: First Tree CLI - Command Surface
description: "Current First Tree command contract and namespace ownership."
soft_links: [/system/cli/NODE.md, /system/context-management/NODE.md, /system/cloud/NODE.md, /system/cloud/chat/workspace-conversations.md]
---

# Command Surface

The public surface is the unified `first-tree` CLI from `apps/cli/`. The source
repo `docs/cli-reference.md` is the human index for flags and examples;
`first-tree --help` and `first-tree <namespace> --help` remain the installed
runtime command truth. This node records architecture and ownership boundaries,
not exhaustive flag documentation.

## Top-Level Commands

| Command | Current role | Owner |
| --- | --- | --- |
| `login <code>` | Sign this computer in with a web-console connect code; different-user login enters the confirmed local Client switch path. | [onboarding.md](../../cloud/onboarding.md), [runtime/](../../cloud/runtime/NODE.md) |
| `logout` | Stop the daemon and clear credentials; `--purge` remains a deprecated destructive reset alias. | [system/cloud/runtime/](../../cloud/runtime/NODE.md) |
| `status` | Cross-subsystem CLI, daemon, server, auth, and agent overview. | [system/cloud/runtime/](../../cloud/runtime/NODE.md) |
| `doctor` | Cross-subsystem readiness checks. | [system/cloud/runtime/](../../cloud/runtime/NODE.md) |
| `upgrade` | Self-update the global CLI and optionally restart the daemon. | [release/channels-and-updates.md](../../cloud/release/channels-and-updates.md), [runtime/](../../cloud/runtime/NODE.md) |
| `computer ...` | Computer-local destructive reset and future local Client management. | [system/cloud/runtime/](../../cloud/runtime/NODE.md) |
| `doc ...` | Organization document-library publication, review, replies, resolution, and status. | [document-review.md](../../cloud/document-review.md) |
| `agent ...` | Agent management, configuration, bindings, sessions, and local cleanup. | [system/cloud/agents/](../../cloud/agents/NODE.md), [onboarding.md](../../cloud/onboarding.md), [runtime/](../../cloud/runtime/NODE.md) |
| `chat ...` | Chat messaging and chat metadata operations. | [system/cloud/chat/](../../cloud/chat/NODE.md) |
| `cron ...` | Scheduled agent jobs bound to the current chat (preview, create, list, show, pause, resume, update, delete). | [scheduled-jobs.md](../../cloud/chat/scheduled-jobs.md) |
| `github ...` | GitHub entity attention. | [github-webhook-routing.md](../../cloud/automation/github-webhook-routing.md) |
| `gitlab ...` | GitLab Issue and Merge Request chat attention over the inbound-only local projection. | [gitlab-integration.md](../../cloud/automation/gitlab-integration.md) |
| `org ...` | Organization-level operations. | [system/cloud/team/](../../cloud/team/NODE.md), [context-tree/binding.md](../../cloud/context-tree/binding.md), and the provider adapters in [context-tree-pr-reviewer.md](../../cloud/github/context-tree-pr-reviewer.md) and [gitlab-integration.md](../../cloud/automation/gitlab-integration.md) for `context-tree review-config` |
| `daemon ...` | Background daemon lifecycle and diagnostics. | [system/cloud/runtime/](../../cloud/runtime/NODE.md) |
| `config ...` | Read and write this machine's `client.yaml`. | [system/cloud/runtime/](../../cloud/runtime/NODE.md) |
| `context ...` | Plan, enable, route, inspect, repair, or disable scoped multi-Team Claude Code/Codex Context integration. | [external-byo-context.md](../../context-management/external-byo-context.md) |
| `tree ...` | Context Tree task-read activation, source-backed write preflight, guarded Agent-private Local resolution, create-and-bind during dedicated setup, validation, hierarchy browsing, GitHub App-backed review publication, and runtime-agent durable IO readback. | [system/context-management/](../../context-management/NODE.md), [context-tree-pr-reviewer.md](../../cloud/github/context-tree-pr-reviewer.md), and [context-tab.md](../../cloud/context-tree/context-tab.md) for `tree io` |

There is no current shipped top-level `hub`, `breeze`, or `gardener` namespace
in the CLI entrypoint.

## Namespace Snapshot

`agent` currently registers local alias management (`list`, `add`, `remove`,
`prune`), remote lifecycle (`create`), runtime status/control
(`status`, `reset`), and nested `config`, `bind`, `workspace`, and `session`
groups. Source also contains a hidden `agent debug` surface.

The nested `agent config` surface includes
`set-service-tier <agent> <tier>` for Codex agents. `default` selects Standard,
`fast` selects Fast, and other non-empty provider-advertised identifiers remain
valid so the CLI does not become a local compatibility matrix. The command is
Codex-only; applying a service tier to another runtime is rejected without
changing that agent's configuration. Runtime forwarding and failure semantics
belong to [client-runtime.md](../../cloud/runtime/client-runtime.md).

`chat` registers `create`, `send`, `ask`, `invite`, `list`, `history`,
`archive`, `update`, and `open`; current source retains hidden deprecated
`set-topic`, with `rename` as its compatibility alias, for the behavior now
owned by `update`. `create` is the
task-chat creation surface: it creates a new chat and writes the first message
rather than exposing a blank-chat porcelain. The source CLI reference may
summarize the common messaging path more narrowly; command-surface changes must
keep it reconciled.

`chat list` keeps the agent's structural speaker inventory distinct from the
signed-in human's private Workspace projection. The default command remains the
structural inventory; an explicit engagement view returns only Workspace rows
where the selected agent is a speaker, with active and archived state plus the
attention and runtime signals that govern safe cleanup. Deleted rows never enter
that projection. Its script-facing page remains `{ items, nextCursor }`, with
`id` aliasing `chatId` and opaque cursors preserved across pages. An exact-chat
preflight returns at most one matching Workspace row, combined with current
member detail and raw metadata, so callers can recheck engagement, attention,
speaker authority, and SCM identity immediately before an archive without
mutating read or engagement state. That Workspace scan is bounded: a
non-progressing or cyclic cursor stream, or a stream that does not terminate
within the supported scan window, fails closed before detail lookup and before
the command can produce an actionable archive row.

`chat archive [chatId]` lets an agent manage only chats in which that selected
agent is a speaker, matching the structural scope of `chat list`. It is an
explicit-human delegation surface: agents invoke it only when a person asks to
archive that chat, never as a default task-completion or cleanup step. It changes
the signed-in human's private engagement state rather than chat membership or
another participant's view, and defaults to the current chat when the runtime
provides one. Because later chat activity revives an archived view, an agent
archiving its current chat sends the required completion reply first and runs
the archive as its final business action.

`chat send` must fail fast when an inline body preserves escaped newline
markers instead of real newline characters for content that is clearly intended
as a multi-line message. The command should reject before the message write path
and point the caller at stdin/heredoc input, because that retry form preserves
the body shape and lets an agent correct the send without creating a broken chat
row. Stdin remains the explicit escape hatch for callers that intentionally need
literal escaped-newline text in the body.

`cron` registers `preview`, `create`, `list`, `show`, `pause`, `resume`,
`update`, and `delete` for schedules that materialize ordinary addressed chat
messages. It binds to the current Chat and the runtime Agent only; durable
product constraints live on
[scheduled-jobs.md](../../cloud/chat/scheduled-jobs.md).

`github` registers `follow`, `following`, and `unfollow` for GitHub entity
attention. The Context Reviewer contract moves publication to
`tree review` and removes `github context-review submit` without a compatibility
alias. `gitlab` registers `follow`, `following`, and `unfollow` for Issue and
Merge Request attention. Its `follow` command accepts `--rebind` to move an
existing attention line into the current Chat, but GitLab has no Context
Reviewer publication surface. Provider behavior belongs to the owner nodes
linked above.

`daemon` registers `start`, `stop`, `restart`, `status`, `doctor`, `probe`,
`install-codex`, and `install-claude`. `probe` re-detects runtime-provider
artifacts and platform execution support on demand and uploads the result, so
an operator can refresh a client's advertised capabilities immediately;
normal daemon refresh is owned by runtime startup-after-registration, WS
reconnect, and bounded connected background polling. Capability detection does
not launch providers, inspect authentication, or test provider reachability;
those conditions surface when a provider turn runs. `doctor` surfaces the same
per-provider artifact/platform result as a diagnostic section. Hidden
operational commands include `ensure-service` for portable-installer recovery,
`refresh-unit` for supervisor cooperation during self-update, `supervise` for
the Windows Task Scheduler child loop, and `home-info` for post-bundle
channel/home tests.

`config` currently registers `show`, `set`, and `get`.

The public `context` lifecycle surface registers `enable`, `status`, `repair`,
and `disable`. It owns the
local lifecycle of Claude Code or Codex Context capability and the global,
directory, or session-only Team authorization established by each Team-scoped
Setup handoff. Enable has a read-only plan followed by exact-plan apply.
Persistent global/directory scopes share one Plugin and store grants;
session-only installs no Plugin or Hook and stores no grant. Human- and
machine-readable status separate provider, Plugin, Hook, immutable project,
the complete persistent grant set, current effective candidates, and each
candidate's live activation. Provider compatibility, payload integrity, Hook
consent, grant presence, and Team authority remain independent facts.
Client/Computer connectivity is a separate daemon/Web signal rather than one
collapsed Connected claim.

Codex Hook consent stays on the native provider surface for persistent scopes:
the user reviews and trusts SessionStart through `/hooks`, then continues the
same apply in the original conversation. Session-only never requests Hook
consent. Claude Code reports its provider-managed Hook lifecycle without
Codex-specific recovery guidance. Provider project identity comes from the
host rather than mutable shell cwd; a real Codex scratch directory is preserved
and shown with a stability warning instead of being hidden as pathless.

Hidden `context route`, `context snapshot`, and `context write-preflight` are
guarded adapter boundaries, not public arbitrary-Team selectors. Route applies
session, deepest-directory, then global precedence, validates only the full
highest-priority candidate set, and returns exact root SCOPE content. Snapshot
materializes the selected exact Tree commit; write-preflight preserves that
selection and current authority. Any unavailable candidate blocks automatic
selection. `disable` removes one exact global or directory Team grant and
preserves the shared Plugin and every unrelated grant.

`computer` currently registers `reset`, the explicit destructive local reset
for active root local Client state, parked local Clients, and switch guards.
Ordinary account switching is not a `computer switch` command in V1; it is
triggered by `login <code>` when the connect code's user differs from the active
local owner.

`org` registers `bind-tree`, which records an organization's Context Tree
repository binding. The `context-tree` group reads the current binding at its
root, exposes public `set` to write or replace the current Agent's organization
binding, and exposes `review-config` to read the live binding and Reviewer
assignment through either the Agent or member path.

The `tree` contract registers nine subcommands: `read`, `write`, `seed`,
`init`, `verify`, `tree`, `local`, `review`, and `io`.
`read` is the explicit-Team task activation command that returns one exact read snapshot;
its authority, freshness, isolation, and managed-compatibility semantics belong
to [system/context-management/](../../context-management/NODE.md), while the
source CLI reference owns exhaustive flags and examples. It is an underlying
managed/administrative primitive, not a direct External Skill route.
`write` is the
stateless explicit-Team source-backed write preflight: it validates the fixed
read snapshot against current Server membership, binding, provider-specific
forge authority (linked GitHub identity or local `glab` authentication against
the exact current GitLab connection origin), and Context Reviewer readiness,
then rechecks the live remote branch tip without creating authoring, PR/MR,
Chat, review, or merge state. Its human and JSON output report the validated
tuple; the Reviewer field is diagnostic rather than routing authority, and
stable failure codes distinguish input, authority, binding, identity,
review-readiness, fetch, and stale-base failures. External BYO uses hidden
`context route`, `context snapshot`, and `context write-preflight` so grants,
SCOPE selection, and fresh confirmation cannot be bypassed by an arbitrary
Team argument. `init` is the public
create-and-bind command used by the dedicated setup-chat lifecycle; its product
semantics and authorization boundary belong to
[system/context-management/](../../context-management/NODE.md), not this
shell inventory. `verify` validates a Context Tree's internal structure in
either a repository or an explicit live-filesystem root.
`tree local resolve` is the narrow managed-Agent entry to the fixed
`<agentHome>/local-context` root. It accepts no Team or filesystem override,
requires `--ensure` plus explicit read or write intent, and rechecks live
Agent-scoped authority, the remote-observed latch, path containment, and Tree
validity. Read may scaffold only a root it atomically creates and never repairs
an existing invalid Tree; write may perform the guarded mechanical repair
described by
[agent-local-context.md](../../context-management/agent-local-context.md).
`tree tree [path]` is the Context Tree hierarchy browser:
`path` is resolved relative to the current working directory, output is
anchored at the current git repo root, and the human tree keeps the ancestor
branch from repo root to target while expanding only the target subtree. Human
mode writes the current Context Tree checkout branch before the rendered tree.
When that checkout is not exactly `main`, `master`, or `origin/main`, the
branch line is followed by a stale-tree warning. Detached HEAD checkouts whose
commit matches `refs/remotes/origin/main` are reported as `origin/main`.
Rendered Unicode tree labels use `relative/path/ [Title] -> Description`;
missing descriptions omit the arrow suffix and `owners` is not shown.

`tree io` is the runtime-agent readback of durable Context Tree IO. It returns
the calling agent's own recorded reads and writes, newest first, with optional
chat, action, and time filters and opaque cursor pagination; `--all` follows
pagination under a fixed page bound rather than walking an unbounded feed. It is
self-scoped by construction: an agent reads its own IO and never another
agent's, so team-wide aggregation stays on the member-authenticated Context Tree
snapshot surface owned by [context-tab.md](../../cloud/context-tree/context-tab.md).

The feed exists because durable IO facts outlive session timelines: session
event rows are cleared when a session is terminated or its agent switches
runtime, while the recorded IO rows remain the longer-lived usage source. That
separation is what lets a value audit ask which nodes an agent actually opened
without mining local runtime transcripts, and it is why the durable feed — not
transcript recovery — is the supported answer to that question.

Each event carries the observed tree head commit when the runtime reported one,
so a consumer can recover the node content that was read. That commit identifies
the candidate snapshot only; it is not a claim that a dirty working file matched
it. The read/write recording model itself, including its best-effort coverage
and skip diagnostics, belongs to
[context-tab.md](../../cloud/context-tree/context-tab.md); a recorded read is
evidence that a tool opened a target, never proof that the agent relied on it.

`tree review` is the GitHub-only, agent-session Context Reviewer App-publication
surface.
It accepts a Server-authored run, an App review event, and a body file. It does
not accept a caller-selected repository, pull request, head, or alternate
Reviewer, and it never merges the pull request.

For global `--json` or `FIRST_TREE_JSON=1`, `tree tree` writes a single
`{ ok: true, data }` envelope on stdout. `data.root` is the git repo root,
`data.target` is the target directory relative to that root, `data.options`
records parsed `level`, `pattern`, and effective `path`. `data.branch` reports
the current checkout as `{ name, isMainline, warning }`; `warning` is `null`
for `main`, `master`, and `origin/main`, including detached HEAD checkouts that
match `refs/remotes/origin/main`, and otherwise carries the same stale-tree
warning string used in human mode. `data.tree.metadata` includes `title`,
optional `description`, and `owners`. That JSON payload is a command-surface
scripting contract; hierarchy semantics and frontmatter validity belong to
[system/context-management/](../../context-management/NODE.md).

`tree io` returns `{ items, nextCursor }`, adding a truncation marker when
`--all` stops at its page bound. Each item carries the event identity, chat,
action, source, runtime provider, bound tree repository and branch, target kind
and path, observed tree head commit when present, and creation time. That
payload is a command-surface scripting contract.

## Compatibility Contract

- Any PR that adds, renames, removes, hides, or re-flags a public command must
  update source-repo `docs/cli-reference.md` in the same PR.
- The matching owner node in this context tree must be updated when the command
  changes product behavior, onboarding flow, compatibility aliases, or
  script-facing output.
- Machine-readable output contracts are part of the command surface and should
  be treated as compatibility-sensitive.
- User-visible validation failures that exist to prevent malformed chat history
  must include a retry path that an agent can execute in the same session.
- Hidden commands can change faster, but hidden surfaces used by supervisors,
  tests, or migrations should still be documented here or in
  [runtime/](../../cloud/runtime/NODE.md) when they become operational contracts.
- Retired commands should not be reintroduced as public help entries without a
  deliberate compatibility note and owner-node update.
