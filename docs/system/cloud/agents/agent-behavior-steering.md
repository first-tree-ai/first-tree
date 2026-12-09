---
title: "Agent Behavior Steering"
soft_links:
  - /system/architecture.md
  - /system/cloud/agents/resources.md
  - /system/cloud/runtime/client-runtime.md
  - /system/cloud/runtime/daemon.md
  - /system/cloud/chat/messaging.md
  - /system/context-management/NODE.md
  - /system/context-management/external-byo-context.md
---

# Agent Behavior Steering

## Decision

Managed Agent behavior steering happens at the agent's startup cwd via layered
channels: the shared **briefing** file, provider/session **chat-context
prompt**, trusted **per-message contracts**, **agent runtime hooks**, and
**skill payloads**. Each channel has its own lifecycle owner — the briefing
carries stable agent/org content and is rewritten by the runtime on session
start / resume; per-chat Current Chat Context is injected through the active
provider/session path; a per-message contract is synthesized only for a
server-validated inbound relation and expires with that turn; agent runtime
hooks are installed in-process; and one Client reconciler settles Core plus
effective Team Skills in the active provider's native root before provider use.

External Claude Code or Codex Context integration is a separate scoped
activation lifecycle. Global and directory grants share a user-scope provider
Plugin containing stable discovery descriptions, activation and SessionStart
adapters, and versioned loader calls. Complete Read/Write workflows and the
canonical Context Tree Policy remain in the current CLI's immutable
exact-release Core payload. Session-only activation supplies verified loader
commands without installing a Plugin or Hook. Both carry the same
source-artifact Write routing facts as the Managed briefing, but task-level
SCOPE routing chooses only among the applicable authorized Teams. Neither path
creates or steers a First Tree Agent, Chat, or runtime session.

Tree repos and source repos store **content** (tree nodes, code), not runtime artifacts — their clones must never carry runtime fixtures a human or a second agent could load as if they were live context. This is the same claim that [system/architecture.md § Agent Runtime Artefacts Live at the Agent's Startup Cwd](../../architecture.md) names at the architecture level; this node holds the channel layering and the cross-cutting constraints.

## The Steering Channels

**Briefing** — `<cwd>/AGENTS.md` plus a `CLAUDE.md` symlink pointing at it. Content is built by `packages/client/src/runtime/agent-briefing.ts` from server-managed agent identity, the structured prompt stack the server projects into `prompt.sections` (team prompt resources plus the per-agent inline fragment, each tagged with its provenance scope; `prompt.append` remains the legacy merged blob for older clients), the selected remote/Local/none Context source, and stable runtime operating rules; written to disk by `runtime/bootstrap.ts`'s `writeAgentBriefing` + `ensureClaudeMdSymlink` on session start / resume / config hot-switch. Managed providers read the same workspace-root file for stable agent/org content; provider-native discovery differs, with Amp, Codex, and OpenCode reading `AGENTS.md` while Claude Code loads the `CLAUDE.md` view through `settingSources: ["project"]`.

**Provider/session chat-context prompt** — per-chat Current Chat Context (chat id, topic, description, title, participants, and delegate owner when present) is not written into the shared briefing. It is injected at the provider session/resume boundary through the provider's prompt channel: Claude SDK sessions use the SDK system-prompt append channel, Claude TUI sessions use an append-system-prompt file, Kimi uses its SDK role-additional channel, and Amp, Codex, Cursor, Grok, OpenCode, and Pi consume one escaped prompt payload on the next messageful provider turn because they expose no separate runtime-owned system-prompt channel. The payload labels field values as chat metadata/data, not instructions, and escapes structure-forming characters so metadata cannot close its wrapper or forge prompt sections. A queued message cannot consume a one-shot payload before a provider turn starts, and abort or replay-safe retry restores it until the delivery settles.

**Trusted per-message contract** — a narrow inbound message relation may require behavior that is neither stable briefing policy nor user-authored Chat content. The Server first validates the relation and stamps a server-owned marker; at delivery, the Client runtime synthesizes a fixed contract ahead of the visible message. The marker persists so redelivery regenerates the same contract, while the hidden steering text itself does not enter Chat history or the shared briefing. Arbitrary message metadata and visible user text cannot mint this channel. Ask agent uses it to tell the original asker to answer only from existing context, avoid continuing the original task or resolving the request, and deliver exactly one clarification reply through the named Chat reply path. This is behavioral steering rather than provider-level tool enforcement.

**Agent runtime hooks** — `<cwd>/.claude/settings.json` SessionStart entries, `<cwd>/.codex/hooks.json`, and the `[features] codex_hooks` flag in `<cwd>/.codex/config.toml`. Installed in-process by `@first-tree/client` at session bootstrap, only at the `workspace-root` source binding; the install / strip path is symmetric across binding modes and preserves user-added entries inside the same files. Hooks are a runtime enforcement channel, not the default answer to prompt / briefing conflicts: when the invariant can be expressed as a provider-neutral prompt or provider/session prompt contract, that contract is the first-choice steering mechanism.

**Skill payloads** — Managed workspaces project complete bundled Core
directories and self-contained effective Team Skill targets into exactly one
native root: Claude SDK/TUI use `<cwd>/.claude/skills`, Amp, Codex, and Pi use
`<cwd>/.agents/skills`, Cursor uses `<cwd>/.cursor/skills`, Grok uses
`<cwd>/.grok/skills`, Kimi uses `<cwd>/.kimi-code/skills`, and OpenCode uses
`<cwd>/.opencode/skills`. Team
Resources retain derived inline fields for rolling compatibility, but an
attachment-backed Team Skill projects its authoritative complete bundle,
including supporting files. Present or persisted attachment authority never
downgrades to an inline fallback; legacy bundle-less Team Skills remain inline
while they are converted. The default Core family is always desired across
remote, Local, and none Context-source states:
`first-tree-welcome`, `first-tree-seed`, `first-tree-file-bug`,
`first-tree-qa`, `first-tree-read`, `first-tree-write`,
`context-tree-review`, and `context-tree-audit`. Team Skill authority comes
from the effective Cloud Resource snapshot; the same settled reconcile result
feeds the briefing's path-free Team Skill rows. Shared Context Tree policy
lives in the generated briefing; workspace Skills apply that baseline in their
concrete workflows. The public Core inventory remains eight names; Managed
release payloads also carry private Local variants of `first-tree-read` and
`first-tree-write`. Source publication selects exactly one matching variant
under each public name together with the briefing, manifest, and provider
admission. Local variants treat content as Agent-private live filesystem truth
and the Local briefing forbids Seed, Reviewer, or Audit against it. Persistent
External providers receive a user-scoped thin Plugin that discovers versioned
loader calls; session-only activation receives
only verified loader commands for the current conversation. Both resolve the
same canonical Read/Write and Policy sources from the current immutable exact
CLI release. Payload presence never authorizes a Team or turns unavailable
remote authority into Local fallback.

## Cross-Cutting Constraints

1. **Managed steering is workspace-root; External Context is provider-scoped and Team-authorized.** Tree repos and source repos with non-`workspace-root` bindings are content, not runtime steering surfaces, and their clones must not carry runtime fixtures. Managed agent runtime hooks, briefing, and the full Skill family stay at workspace root; chat-context prompts and trusted per-message contracts are runtime-authored at delivery boundaries rather than stored in a source or Tree checkout. Persistent External discovery adapters live only in the provider's user-scope Plugin lifecycle, canonical External Core payloads remain in the immutable CLI release, and First Tree records account-scoped global/directory Team grants; session-only loader handoffs and candidate receipts remain non-persistent. Neither path writes runtime artifacts into source or Tree repos. Provenance ambiguity — which copy is canonical, the repo copy, the briefing copy, or the runtime-installed one — is the failure mode this rules out.

2. **The briefing is the shared stable channel, not the per-chat channel.** Managed providers read the same on-disk briefing for stable agent identity, prompt resources, selected Context source, source-repo declarations, and First Tree operating rules. Updates anywhere in the stable prompt stack — team prompt resources or the per-agent inline fragment, both surfaced through the server-projected `prompt.sections` — take effect on the next session start / resume via briefing rewrite; the Claude Code SDK additionally rewrites the briefing before its in-session config hot-switch. A rewrite alone, however, does not re-steer a session that has already accumulated a transcript: a resumed Claude session is anchored to the behavior its transcript established, and a resumed Codex thread read AGENTS.md once at thread init and never re-reads it — so a changed-but-freshly-written briefing is not salient enough to shift either. The failure mode this guards against is a session silently continuing under a retired operating contract (for example, still relying on a removed reply path). The runtime therefore tracks, per session, a fingerprint of the briefing the last delivered turn ran under, and prepends a one-time re-read notice to the next turn whenever the briefing about to take effect differs from that baseline — covering a cold resume, a mid-session config hot-switch that rewrote the briefing (Claude restarts its query; Codex rebuilds the briefing before the next injected turn), and a session with no recorded baseline (one predating this mechanism, treated as changed and nudged once). The notice rides the provider's own next-turn channel — for example, the Claude SDK message, the Codex Current Chat Context payload, or OpenCode's next messageful standard-input payload — and the baseline only advances once the turn is actually delivered, so a failed delivery keeps the notice pending. Per-chat Current Chat Context stays outside this shared file so sibling chats of the same agent cannot overwrite each other's chat metadata.

3. **Per-message contracts require server-established trust and a one-turn lifecycle.** They may constrain how one validated inbound relation is answered and where that answer is delivered, but they do not modify the stable prompt stack, become visible Chat content, or silently convert arbitrary metadata into instructions. A marker is meaningful only after the Server has established its authority and relation; redelivery may regenerate the contract, but unrelated later turns do not inherit it. When a contract asks an agent not to use other tools, that remains a behavioral requirement unless the owning provider path separately establishes an enforcement boundary.

4. **Two distinct hook classes, two distinct placement rules.** Agent runtime hooks (Claude / Codex SessionStart) live at workspace-root only — they enforce per-session behavior for the agent that starts there. Git hooks (`pre-push`, etc.) physically live inside the tree repo because git only inspects the operated repo's hooks; that channel is managed separately and does not violate constraint 1.

5. **Managed Skills have one provider-native projection; External Context
   installs only a thin discovery adapter.** A Managed workspace reconciles
   the full Core family plus effective Team Skills before provider use, but
   only into that provider's native root. Its selected Context source also
   chooses the public remote or private Local Read/Write payloads under stable
   names; the source, Skills, manifest, identity, briefing, and provider
   admission publish as one coherent state. A runtime switch settles and
   verifies the new root before retiring recorded targets from the old root.
   Config unavailability
   preserves last-known-good Team targets until an authoritative snapshot can
   converge them; it is not interpreted as an empty authoritative set.
   Installing the full small Core set keeps `AGENTS.md` / `CLAUDE.md` and the
   on-disk payloads aligned even if a Context Tree is created while the agent is
   already running. Persistent External Claude Code or Codex receives stable
   discovery descriptions, lifecycle adapters, and versioned loader calls;
   session-only receives only verified loader commands for that conversation.
   Seed remains on the dedicated Managed setup-chat path. The loader resolves
   the same canonical Skill and Policy sources from the current immutable CLI
   release, so Core-only changes do not require adapter reinstall, reload, or
   repeated trust. Trusted External activation sets `consumerKind: byo`, while
   the Managed runtime sets `consumerKind: managed`; the canonical Write Skill
   uses that trusted mode to require a fresh exact-plan user confirmation
   before every BYO mutation without changing the Managed write gate. One
   canonical routing source supplies the
   concrete-artifact Write trigger to both the Managed briefing and connected
   external activation contract. Its non-exhaustive examples align with the Write
   Skill discovery surface: PR/MR, forge Issue, design doc, meeting or decision
   note, commit discussion or review thread, and pasted source. The Skill's
   accepted sources stay broader: a completed source change requires explicit
   Tree-write intent or a later routed artifact, while Audit findings use the
   dedicated Maintenance handoff. An unbound or unauthorized External session
   has no Tree authority merely because payloads or routing facts are present.

6. **Briefing internal layout is stable and cache-friendly.** Volatile per-chat context is outside the shared briefing, so prompt-cacheable agent/org content does not churn when the same agent works in sibling chats. Do not reintroduce Current Chat Context or per-message contracts into `AGENTS.md` / `CLAUDE.md`; providers that need them receive the corresponding runtime-authored delivery payload instead.

7. **The briefing is the unconditional Managed First Tree surface.** Always-present Managed rules are generated inline instead of routed through a repo-local `first-tree` skill payload. The briefing carries communication principles, daemon lifecycle guardrails, asking-human mechanics, GitHub and GitLab provider / entity-attention contracts, workspace/source-repo mechanics, the shared Context Tree Policy baseline, tree read/write triggers, and the CLI namespace overview. Its `## First Tree Family` map lists the repo-local payloads installed in every Managed workspace: `first-tree-welcome`, `first-tree-seed`, `first-tree-file-bug`, `first-tree-qa`, `first-tree-read`, `first-tree-write`, `context-tree-review`, and `context-tree-audit`. Those skills stay on the description-triggered path: onboarding kickoff loads `first-tree-welcome`, empty-tree bootstrap loads `first-tree-seed`, First Tree bug reports load `first-tree-file-bug`, task-scoped reads load `first-tree-read`, testing, validation, reproduction, release qualification, performance assessment, or QA case maintenance loads `first-tree-qa`, and explicit broad stored-normal-content audits load `context-tree-audit`. A concrete source artifact loads `first-tree-write` only when it changes a durable decision, constraint, ownership, or cross-domain relationship; implementation-only artifacts skip the write and no artifact means no write task. Context Tree review and audit triggers each take exclusive precedence over `first-tree-read`: review stays on the detached pull-request or merge-request head, while audit fixes discovery to a stable detached snapshot of the actual binding branch, never the forge default branch, and validates it before semantic reads. Connected external provider activations receive the same source-artifact routing facts in a neutral scoped-activation envelope and lazy-load the same canonical Policy through guarded Read/Write; those routing facts select a workflow but provide no Tree mutation authority, and external sessions do not receive Managed Chat, workspace, or Agent runtime rules.

   The GitLab rules on this unconditional surface separate provider actions
   from First Tree Chat attention. Agents use the current user's `glab`
   identity for GitLab operations, then run `first-tree gitlab follow <url>`
   after creating an in-scope Issue or Merge Request so its inbound activity
   reaches the task Chat. The follow may remain pending until a matching valid
   webhook and may be moved with `--rebind`; a follow failure does not invalidate
   the forge entity. Native `glab` subscriptions affect only that GitLab
   account's personal notifications and are used only when the human explicitly
   asks. Exact native forms, repository / host disambiguation, and
   command-specific failure handling remain on the on-demand `glab ... --help`
   discovery surface instead of belonging to a repo-local skill.
   The briefing is a compact operating console, not a full maintenance
   manual. Content belongs in the generated briefing only when it is an
   always-present behavior contract or a routing entry whose absence can
   cause a protocol-level failure: console versus outbox, human `send` /
   `ask` / `update` routing, agent no-courtesy wake-ups, raw markdown body
   transport, source-repo worktree safety, GitHub and GitLab provider /
   entity-attention contracts, Context Tree read/write triggers, the installed
   skill family, and generated provenance. The generic Write route uses
   non-exhaustive examples aligned with Skill discovery rather than promoting
   every accepted Source Gate input into an automatic trigger. Low-frequency
   runbooks, migration scripts, long examples,
   one-off incident narratives, command flag catalogs, and detailed skill
   workflows live in skill payloads, CLI help, source-repo docs, tests, evals,
   or PR descriptions. Adding a new runtime rule therefore starts with a
   placement decision: put hard behavior contracts and discovery pointers in
   the briefing; put reference material and task-specific procedures in the
   narrowest on-demand surface.

8. **Cleanup of agent runtime artefacts in source repos is bounded.** When cloud-side provisioning (or any other code path) needs to remove runtime fixtures from a bound source repo, it touches only paths that carry an explicit First-Tree signal — currently the `first-tree*`-prefixed entries under `.agents/skills/` and `.claude/skills/`. A source repo that shows **no** First-Tree signal at all is left alone entirely; the cleanup must not "tidy up" a repo just because it sits next to a tree-managed workspace. The dual-purpose `AGENTS.md` / `CLAUDE.md` files (which usually carry contributor instructions in addition to any First-Tree-managed section) are never deleted as part of cleanup — when a managed block is stripped, only the First-Tree-delimited region inside the file is removed, preserving any contributor-authored content in the same file. This constraint exists because cleanup is the one place where the runtime touches *content* repos, and over-eager deletion there is irreversible from the agent's side.

9. **The assembled briefing is generated output, never a prompt source.** The standalone per-agent inline prompt fragment is the only prompt content an agent may edit about itself (round-tripped byte-for-byte via `agent config prompt show <agent> --raw` / `prompt set <agent> -f <file>`); team prompt resources are Cloud-managed and read-only for agents, and every other briefing section is runtime-injected. Agent scope alone does not imply editability: the server-projected `prompt.sections` carries an `editable` flag that is true only for that standalone inline fragment, while inline *replacements* of team prompt resources — agent-scoped but owned by resource bindings — project as non-editable, are excluded from the `--raw` export, and are managed in Cloud rather than via `prompt set`. The briefing makes this self-describing — it opens with a generated-file banner carrying the `first-tree:generated` marker, and section headings are provenance-labelled (`# Team Prompt (team-shared — read-only for agents)`, `# Agent Prompt (this agent only — editable)` for the editable fragment alone, `# Agent Prompt Overrides (this agent only — managed via resource bindings)` for binding-managed replacements, `(First Tree Managed)` suffixes elsewhere) — so no non-editable content ever renders under an editable heading. Write paths enforce it in two tiers: a prompt body carrying the generated marker is conclusive evidence of a copied briefing and is hard-rejected by the server with no override; a body that merely contains line-anchored briefing headings is heuristic evidence and is rejected only by the CLI, with `--force` as the escape hatch for legitimate quoting. The failure mode this rules out: an agent asked to rewrite its own prompt copies the assembled `AGENTS.md` back into the per-agent fragment, freezing a stale snapshot of the team prompt and runtime-managed sections inside a slot that layers *on top of* them — duplicated, eventually contradictory instructions on every later session.
