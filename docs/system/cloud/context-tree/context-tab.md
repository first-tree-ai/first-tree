---
title: "Web Console — Context Tab"
description: "Web Console Context tab read model, usage signals, and read/write activity boundaries."
soft_links:
  - /system/cloud/web-console.md
  - /system/cloud/NODE.md
  - /system/cloud/github/github-app.md
  - /system/cloud/automation/gitlab-integration.md
---

# Web Console — Context Tab

The Context tab is the user-facing Context Tree surface inside Agent Hub. It is a read-only perception and governance view: it shows whether the selected team's Context Tree is live and fresh, which top domains changed recently, and how often agents used Context Tree context for decisions.

It is not a Context Tree editor, markdown browser, or graph explorer. This
read-only boundary applies to the Context Tree view. The separate
[Documents section](../document-review.md) shares the tab and supports document
publication and review under its own deployment-flagged contract.

---

## Decision

**2026-05-14: Context tab is Live/Fresh-first and selected-organization scoped.**

The tab's first screen should answer "is this team's Context Tree live and fresh?" before showing detail. Its primary proof points are the latest successful update time, a seven-day top-updated-domain map, and aggregate agent usage of Context Tree context.

This supersedes the 2026-05-11 Updates-first framing. Design review showed that an update queue made the tab feel like a low-priority audit log, while the highest-value first impression is that the team's Context Tree is actively maintained and available to agents as fresh decision context.

All data on the tab is scoped to the currently selected organization in the Web Console. A user's primary/default organization can seed the initial selection, but it must not be used as a data-routing fallback for this tab. Context Tree snapshot reads are org-scoped API calls, addressed as `/api/v1/orgs/:orgId/context-tree/snapshot`.

The default product window is the past seven days for both the domain-change map and the usage summary. One-day and thirty-day windows may exist as secondary filters or API consumers, but the first-view product claim is seven-day freshness.

**Feed writes are git-derived and complete; reads stay telemetry; one filterable stream.**

The activity feed answers "who read and who wrote the tree," and writes must never silently disappear. Writes are therefore sourced from the bound Context Tree repo's git history — the same source as the domain-change map — not from session tool telemetry. Telemetry is structurally unreliable for writes: it never records PR-merge commits, drops worktree edits whose path does not match the bound repo, and its committer identity cannot be trusted to name the authoring agent. Each git write is reconciled against write telemetry to attribute the agent when a telemetry write matches the same node in-window; when none matches (for example a GitHub merge identity), the feed shows the honest git author plus commit/PR rather than inventing an agent. Reads remain telemetry-sourced and best-effort because reads produce no commits. The feed is a single time-ordered stream with an All/Reads/Writes filter; aggregate summary counts and the per-agent table stay telemetry-sourced, so those numbers describe telemetry activity, not the git-complete write set.

**2026-08-10: The tab reports influence as well as exposure, and Cloud derives influence from the visible impact note.**

Read counts answer how often the Tree was opened. They cannot answer what it changed, and a node can be opened on every navigation without ever changing an outcome — so exposure alone leaves the Tree's value unfalsifiable. The tab therefore carries a second, distinct, agent-reported measure: how many decisions agents say Tree content shaped in the window, and which nodes they cite. The ranked node list gives a gardener an investigation signal; a node with no reported influence in the covered window may deserve attention, but incomplete coverage means absence is not proof that the node has no value.

Its source is the visible impact note the reader already sees, not a parallel structured payload from the agent. Cloud parses exactly one structurally valid note when the message is written and stores the derived receipt under `metadata.contextDecision`. A hand-maintained second copy can disagree with the visible sentence and nothing at runtime would notice; a derived record is the only shape in which the counted claim and the read claim cannot diverge. A message with no convertible note or multiple notes produces no note-derived receipt and is logged rather than dropped silently. Valid historical structured receipts remain readable for compatibility.

Every influence projection — headline, effect totals, ranked nodes, and recent events — derives from the same schema-valid receipt set. A receipt counts only when at least one citation matches the currently bound repository at forge authority, not on a provider-neutral key: that key drops the HTTPS port by design, which would make two different self-managed GitLab instances compare equal.

Nothing a message body asserts reaches an organization-wide surface. Everything in a receipt — path, repository, commit, heading, summary — is written inside a chat, and Cloud verifies none of it, so the two influence surfaces are separated by who may read them:

- The **recent-events feed** carries the effect, the agent's sentence, and the cited evidence, so an event whose chat the viewer may not open is omitted entirely rather than shown partly redacted. There is no half-visible row and no topic-only placeholder.
- The **ranked node list** is organization-wide and therefore carries only a node path and a count. A citation is admitted only when its path exactly matches a `sourcePath` the current snapshot already exposes to every member; a node the snapshot does not carry is dropped, and with no known paths the ranking is empty. A node's `path` is a navigation identity, not a file, so it is never treated as one — admitting a derived `<path>.md` would allowlist a citation to a file that does not exist. Display title and source link are rebuilt from the snapshot, never from the citation.

Aggregate counts stay organization-wide, matching the existing read/write summary; only body-derived prose narrows to chat access.

A window holding more candidate receipts than one pass reads is reported as truncated, and the surface must present the counts as a floor rather than an answer. The cap applies before validation and repository scoping, so what it drops are candidates, not confirmed decisions.

Influence lives in `messages`, not a dedicated table. Messages are immutable and are never deleted, so they already are the durable statistics source. The reason `context_tree_io_events` exists — its own source, `session_events`, is transient and cleared by termination or archive flows — does not transfer here.

Exposure and influence are never divided into one ratio. A decision is a message and a read is a file open, and the read count also includes navigation opens that the authoring contract explicitly excludes from influence. The two numbers sit beside each other; presenting a percentage would read as a conversion rate while measuring different denominators.

Coverage is managed chats only, and only notes Cloud could read back, and the surface must say so. A BYO session prints its note in the user's own terminal, so those decisions never reach Cloud at all. Left unstated, the number reads as the Tree's total value, and it will understate it further as BYO adoption grows.

Closing the historical gap is a bounded one-off repair, not a standing process. Notes written between the note replacing the structured receipt and write-time derivation landing can be converted by a dry-run-first backfill that requires an explicit time window and organization scope, refuses a global run without acknowledgement, and never overwrites a row that already carries a receipt. It exists because the evidence was already in those message bodies; it is not a licence to rewrite message history outside that window.

---

## Product Boundaries

- **Live/fresh-first, not inbox-first.** Users should first see that the selected team's Context Tree is live and recently updated. Detailed change lists are supporting surfaces, not the first-view product promise.
- **Top-domain map, not graph explorer.** The middle module shows only the top updated top-level domains in the selected window. Deep node changes roll up to their top-level domain, unchanged domains are omitted, and the first view should stay capped to a small set such as four domains.
- **Change breakdown over node totals on domain cards.** Domain cards should emphasize what changed: added, edited, and removed counts. Total node count belongs on the center Context Tree summary, not each domain card.
- **Agent-context-first, not document-first.** Markdown files are source material. The product surface translates them into context updates, owners, affected areas, related context, and source references.
- **Read-only permanently.** Hub must not create, edit, move, delete, commit, or push Context Tree nodes from this tab.
- **Recoverable unavailable states are Settings-first, never an App or repo
  gate.**
  No binding and bound-tree snapshot failures that an admin can investigate are
  organization-scoped setup debt. Their action opens the Binding section of
  Settings → Context Tree, where an admin can inspect the saved pointer, bind a
  tree manually, or create or reuse the private setup task chat keyed to the
  initiating human and selected agent. It is not one organization-wide private
  chat. An older organization-keyed chat may be adopted only when its complete
  participants are exactly that human and agent. The Context tab does not
  inspect GitHub App installation state, enumerate an App repo catalog,
  register source resources, or require a source choice before routing to
  Settings. Inside the setup chat, a non-empty source manifest is authoritative
  and every declared clone must be readable; a missing declared clone is a
  blocking half-provisioned workspace, not permission to substitute another
  source. Only an empty or absent manifest falls back to asking for a local Git
  project path or GitHub repository URL. Members see an admin-owned explanation.
  The tab never edits tree nodes itself.
- **GitLab authentication and operator-owned network failures are not Team
  setup debt.** Cloud intentionally holds no GitLab repository credential, and
  Team users cannot repair deployment origin authorization, DNS,
  resolved-address policy, or egress safety from the product. When one of these
  boundaries prevents Web Context, the Context tab shows every role the same
  neutral Web-preview-unavailable result without raw deployment diagnostics or
  a recovery action. Settings does not repeat that consumption-state notice:
  Settings → Context Tree reports a structurally valid binding as connected and
  keeps binding management and Automatic review controls available. `Connected`
  describes the saved binding, not Cloud snapshot health. Keeping the notice on the
  surface where preview is consumed avoids presenting an operator-owned
  limitation as Team setup debt, while agent-local repository access and
  otherwise authorized Context Reviewer automation remain independent.
  Repository or branch availability, forbidden redirects, invalid bindings,
  and ordinary sync failures remain recoverable setup states.
- **No bound-tree recovery banner from kickoff history.** Once a Context Tree
  binding exists, the Context tab follows the snapshot read model: if the tree
  syncs, the first screen stays live/fresh-first; if the server cannot read it,
  the unavailable state explains the sync problem. A missing historical tree
  kickoff message is not enough to place a "finish setup" entry above a live
  synced tree. A recoverable bound-tree failure uses the same Settings →
  Context Tree entry as an unbound tree and does not branch to an
  App-management action. GitLab
  authentication and operator-owned network-policy failures instead use the
  role-neutral, actionless state above.
- **Usage claims are context-level; the activity feed is agent-action evidence.** Aggregate `usage` may say how many agents used Context Tree context and how many turns used it. The activity feed answers "who read and who wrote each node": reads are best-effort tool telemetry; writes are git-derived and complete, reconciled to an agent when telemetry supports it and otherwise attributed to the git author.
- **Server-managed read model.** Web reads a snapshot from Hub Server. It does not read the user's local checkout, call GitHub directly, or infer product semantics by parsing diffs client-side.
- **Updates before proof.** With current telemetry the tab can claim "agents have a synced team context snapshot" and "this domain changed recently." Aggregate usage (distinct agent count, turn count) over a binding is the appropriate granularity for "used Context Tree context" claims. Explicit IO events are narrower: they are evidence that a runtime tool explicitly read or wrote a tree target, not proof that the agent understood, relied on, or semantically used that node.
- **One filterable feed; diagnostics stay separate.** Reads and writes share a single time-ordered stream with an All/Reads/Writes filter so the much larger read volume never buries writes. Reads are capped recent telemetry; writes are complete for the window. Coverage gaps in the read telemetry are exposed as aggregate skip diagnostics, not as failed or unsupported pseudo-events in the feed.
- **Mature components first.** Tree layout uses `d3-hierarchy`; SVG render is React-native. Markdown preview reuses the existing `react-markdown` dependency. Hand-written code is scoped to the Context Tree read model and update-semantics translation — not generic graph editing or markdown rendering.

---

## Read Model

The server snapshot API returns:

- `contextStatus` and `snapshotStatus` for availability and freshness.
- Provider-specific content availability is independent of review-automation
  readiness. A valid inbound GitLab connection may support automated review
  while its repository content remains unavailable to Cloud.
- Capability-specific availability and recovery diagnosis stays server-owned
  and may be exposed to operator-facing consumers. The Team UI distinguishes
  GitLab authentication and operator-owned network-policy failures from
  recoverable repository, binding, redirect, or sync failures: the former are
  role-neutral and actionless, while the latter continue through the admin
  Context Tree settings.
- `summary` for added, edited, removed, and changed node counts.
- `updates[]` as server-owned update records that can feed top-domain aggregation and detail surfaces.
- `nodes[]` and `edges[]` for the secondary tree overview and source preview.
- `changes[]` for traceability back to source paths and commits.
- `usage` for aggregate Context Tree context usage over the selected window: distinct agent count and turn/event count.
- `io.summary` for aggregate explicit Context Tree read/write activity over the selected window.
- `io.agents[]` for per-agent explicit read/write activity counts and latest activity timestamps.
- `io.recentEvents[]` for the capped, best-effort feed of explicit **read** telemetry (legacy `context_tree_usage`, runtime read-tool telemetry, supported shell read commands). Reads produce no commits, so they cannot be git-derived and stay best-effort with skip diagnostics.
- `io.writes[]` and `io.writesTotal` for the **complete** set of tree writes in the window, derived from the bound repo's git history (one row per changed node, with commit, PR number, risk, and summary) and reconciled against write telemetry for agent attribution. PR-merge and worktree writes appear here even when session telemetry never recorded them; a write that cannot be attributed to an agent carries its git author instead.
- `io.skipped` for aggregate diagnostics about IO candidates that could not be recorded, grouped by skip reason with runtime/tool breakdowns. These diagnostics count only IO candidates such as `tool_call` and legacy `context_tree_usage`, not assistant text, thinking, token usage, or other non-IO session events.
- `influence.decisionCount`, `influence.effects`, and `influence.nodes[]` for how many decisions agents report the Tree shaped in the window, the breakdown across the four effects, and nodes from the current binding ranked by reported influence. Counting is per message: one answer citing three nodes is one decision, while each cited node scores one — so node counts can sum past the headline without either being wrong.
- `influence.recentEvents[]` for the capped feed of those agent reports. A viewer receives an event only when they may open its originating chat; otherwise the event is omitted entirely, with no redacted or topic-only placeholder. Visible events carry the effect, the agent's own impact sentence, and cited nodes at their exact commits.

`updates[]` is part of the server contract. The Web client should not rebuild update semantics from raw node diffs at render time.

Usage telemetry comes from runtime session events emitted when an agent turn has a Context Tree binding and uses Context Tree context. It is not evidence that the agent read any specific node. If usage telemetry is unavailable, delayed, or empty, the tab should degrade to a neutral zero/unknown usage summary and must not block the live/fresh status or domain-change map.

Read IO telemetry is derived from successful runtime events that carry enough repository evidence to map a path back to the bound Context Tree repository. Write telemetry is still recorded — including conservative `git_status_delta` refs detected from the bound tree clone after a successful terminal tool call for newly dirty tree paths — but it no longer sources the feed's writes (those are git-derived). Its role is now **agent attribution**: write reconciliation matches a git write to the agent whose telemetry write touched the same node in-window. Failed terminal tools refresh the baseline without emitting feed refs so their mutations are not reassigned to later successful tools. Under the agent-managed repo model (see [system/cloud/runtime/client-runtime.md](../runtime/client-runtime.md)) the tree clone may not exist when the session starts — the agent clones it on first use per its briefing protocol. The tracker therefore self-heals: when the clone first appears mid-session it adopts an empty baseline (the just-minted clone has no pre-existing dirt) so the *next* successful terminal tool call after the clone lands reports any newly dirty tree paths as deltas. The tool call that establishes the late baseline reports no refs itself — it is the floor against which subsequent calls diff.

Skipped IO diagnostics reuse the same server-side decision logic as event recording and backfill. They exist to quantify coverage gaps such as unsupported shell commands, missing file references, repo mismatches, or inaccessible chats without polluting `io.recentEvents` or changing the live feed into an audit log.

### IO freshness contract

Snapshot GETs are read-only over persisted IO rows: `io.summary`, `io.agents`,
`io.recentEvents`, `io.skipped`, and the write-attribution telemetry are
projections of `context_tree_io_events` and `context_tree_io_skipped_events` in
the selected window. The GET never scans `session_events` and never writes a
read/write or skip decision.

A bounded background task runs every 30 seconds as the fallback that evaluates
still-undecided session events — legacy `context_tree_usage` events from before
the persisted rows existed, and events whose live write failed — and records
their read/write rows or skip rows. One run is bounded per organization (2
batches of 100 events), per organization page (5 organizations), and per event
budget (500 events); it is idempotent across instances. Because evaluation is
asynchronous and bounded, an event can be missing from a snapshot until a later
tick: the first deployment after upgrading, a live write failure, or a backlog
larger than one tick's budget can all leave a gap before the rows land, and the
delay grows with the backlog — each organization drains at most 2×100 rows per
tick and a whole run is capped at 500 rows, so a 10,000-row backlog takes at
least 50 ticks (about 25 minutes at the 30-second interval).

`io.skipped` is the aggregate of the persisted skip rows for the selected
window. Its sources are the same bounded background evaluation and the live
write path deciding IO candidates (such as `tool_call` and legacy
`context_tree_usage`) that could not be recorded — unsupported tools or shell
commands, failed status, missing or invalid file references, repository
mismatches, or a chat outside the organization. Rebindings, binding
initialization, and binding deletion clear the organization's skip rows in the
same transaction so the next evaluation re-judges those events against the
current binding.

---

## Snapshot Mirror Authority And Credentials

**2026-05-15: GitHub-hosted remote trees are fetched with a per-org GitHub App installation token, not a deployment-level PAT.**

When the snapshot mirror needs to clone or fetch a GitHub-hosted remote tree, Hub mints a short-lived (~1h) installation token from the org's bound GitHub App ([github-app.md](../github/github-app.md)) at request time and passes it to git as the basic-auth password. No installation token is cached; each snapshot request mints a fresh one.

This supersedes the legacy deployment-level Context Tree GitHub PAT path. A single deployment-wide PAT held cross-org access to every customer's private tree, gated only by a startup-time repo allowlist; the per-org installation token is the natural multi-tenant boundary, scoped to the one org whose installation minted it.

The route only mints when the binding actually drives a GitHub-hosted remote
fetch. GitLab and unconfigured trees skip installation lookup and token minting
entirely. Legacy/internal snapshot inputs such as `localPath` or `file://` also
skip minting but are not organization bindings.

**GitLab Web Context is anonymous-only and policy-authorized.**

Cloud may clone or fetch a GitLab-bound tree only over credential-free HTTPS
to the Team's current exact GitLab instance origin. The current destination
policy includes the exact public `https://gitlab.com` origin by default; every
other origin requires exact deployment-managed authorization. Resolved
addresses must stay in public space or explicit trusted CIDRs. A deployment
that retains the deprecated compatibility policy instead preserves its exact
destination list and does not gain the built-in origin until migration. The
snapshot path revalidates the live binding, current connection, destination
policy, and DNS around network execution; it forbids redirects and isolates
proxy, credential, and ambient Git authentication inputs. Saving a connection
or binding neither grants nor requires repository-read authority; anonymous
Web Context access is evaluated independently at snapshot time.

Cloud neither requests nor stores a GitLab repository credential. Private
repositories, deauthorized destinations, ambiguous providers, and other
non-anonymous reads therefore produce a provider-specific content-unavailable
state. Agent-local `git` and `glab` access and valid inbound review automation
remain available when their own authority checks pass. This separation keeps
the Web tab's content capability from becoming a hidden source-upload or
cross-network credential channel. The destination allowlist and trusted CIDRs
remain deployment security controls and operator diagnostics; exposing them as
a Team recovery action would imply authority the user does not have.

Mint failures do not append GitHub App installation instructions to snapshot
status detail. The snapshot keeps the underlying sync diagnosis while the
Context UI routes recovery through Settings → Context Tree.

**Installation coverage diagnosis stays server-decided, but it does not gate the Context UI.**

For a GitHub-remote binding, the server may identify an installation coverage
gap only from the conservative combination of a selected-repositories token and
a not-found repo probe. An all-repositories installation, ambiguous forbidden
response, or transient error does not qualify. That diagnosis can support a
later agent explanation or a capability-specific Settings recovery, but the
Context tab neither fetches installation management state nor sends the user to
GitHub. It opens Settings → Context Tree, where an admin may start the same
setup chat so the agent can inspect the full tree and source situation before
proposing recovery.

---

## UI Structure

The expected layout is:

1. Live status hero with a clear live indicator and an exact latest update timestamp.
2. Seven-day top-updated-domain map: center Context Tree summary card, connected top-domain cards, and a subtle breathing motion that communicates liveness without adding semantic noise.
3. Usage summary for the past seven days, phrased as aggregate agent usage of the tree for design decisions.
4. Detail surfaces for updates, source preview, and source path or commit links can exist below or behind drill-in interactions, but they should not compete with the first-view live/fresh message.

Unavailable state is a capability, setup, or sync state, not "zero updates." If
the server cannot read a snapshot, the tab shows the applicable product state
and avoids rendering update counts. Missing bindings and recoverable unreadable
trees send admins to Settings → Context Tree while members see a read-only
explanation that an admin owns recovery. GitLab authentication and
operator-owned origin, DNS, address-policy, or egress failures instead show the
same generic Web-preview-unavailable state to every role and offer no recovery
action. A live snapshot shows no setup CTA, regardless of kickoff history.

---

## Permanent Read-Only Boundary

Read-only is a **product principle, not a phase-limited scope** for Context Tree
content. The Tree view will never grow into an authoring surface. Specifically,
it must not provide:

- An in-page Markdown editor or Context Tree node CRUD.
- A path that commits or pushes Context Tree changes from the browser.
- A shortcut that bypasses the tree repo's forge-native review controls and
  Tree ownership/review-routing flow.

The boundary exists because Context Tree's trust comes from Git-native review, ownership, and traceable history. Moving authoring into the Hub UI would weaken that governance model and warp the tab away from its actual purpose (perceiving the team's decision-context layer that agents stand on) into a document-management product.

## Ownership And Authoring

Context Tree authoring remains Git-native: repo changes, pull requests or merge
requests where the forge supports them, Tree ownership and review routing,
provider-specific review controls, and `first-tree` tooling. A bound GitHub
Context Tree with an enabled, valid, routable Context Reviewer and usable App
coverage uses the App-backed current approval contract. A disabled or
unconfigured Reviewer leaves the ordinary GitHub forge path in place; a
configured-but-degraded Reviewer fails closed until recovery instead of using a
local-user fallback. A bound GitLab Context Tree with an enabled, valid Reviewer
and a matching current connection uses inbound MR events to start the review
task, while the Reviewer records and applies the outcome through its
local `git` and `glab` identity without an App approval or ruleset.
Repositories may add their own CODEOWNERS policy, but the tab does not make
that an intrinsic Context Tree requirement. This tab exists to make the tree's
operational value visible in Hub, not to replace the tree's governance model.

## Obsidian's Role

Obsidian is a useful local deep-look companion, not the primary surface:

- `Open in Obsidian` and links into the source preview are appropriate affordances.
- Backlinks and outgoing-link detail can reuse Obsidian conventions where it helps the user.

Obsidian deliberately does **not** become the Hub `/context` implementation:

- Obsidian is document-first and graph-first; this tab is live/fresh-first.
- Obsidian cannot carry the Hub member JWT, org scope, server snapshot, stale-state model, or per-org usage telemetry.
- Routing `/context` through an Obsidian plugin would turn the tab into a vault viewer and lose the agent-decision-context framing.
