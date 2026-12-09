---
title: Context Tree Model
description: "The Context Tree data model: node anatomy, content-class authority, ownership tiers, soft_links discipline, the double test for what belongs, and the source-system boundary."
soft_links:
  - /system/context-management/NODE.md
  - /system/context-management/task-skill-design.md
  - /system/architecture.md
---

# Context Tree Model

This node defines the **data model** of a Context Tree — the structural and
content rules every node in the tree obeys. The
[NODE.md](NODE.md) of this domain describes the *product* that helps a team
practice Context Management on top of this model; this leaf is the model
itself.

## What A Context Tree Is

A Context Tree is a Git repository with a recursive `NODE.md` index. Each
directory is a **domain**; each `NODE.md` describes the domain, lists its
child domains and leaves, and records the durable decisions that own the
domain at the highest level. Leaf markdown files capture a single durable
decision, constraint, or relationship with enough rationale that a future
reader does not have to re-derive it from PRs, chat logs, or tribal
knowledge.

Three properties make a tree usable across many agents and many months:

1. **Source-of-truth split.** The tree records *what was decided and why*;
   source repos record *how it is implemented*. The tree never mirrors
   source code; source repos never store cross-team decisions.
2. **Owner-reviewed.** Every node has an `owners` list; the team's review
   workflow routes PRs to those owners. The tree's review discipline is
   what makes its claims trustworthy, not the act of writing them down.
3. **Cross-domain by reference.** Domains link to siblings through
   `soft_links`, so a reader following a decision can reach related context
   without the tree duplicating it. Duplication is treated as drift risk,
   not redundancy insurance.

## The Source-System Boundary

The single most common failure mode when teams adopt a tree is using it as
a second wiki — every API signature, every config file, every refactor
goes in. The tree then rots faster than the code and becomes a trap rather
than a guide. The rule that prevents this:

> If the information would rot when the next refactor lands, it does not
> belong in the tree.

| Belongs in the tree                                                  | Stays in the source repo                          |
| -------------------------------------------------------------------- | ------------------------------------------------- |
| A choice between alternatives and why the alternatives lost          | Function signatures, types, class hierarchies     |
| A constraint that shapes future implementation across repos          | Step-by-step implementation walkthroughs          |
| An ownership change or clarified review path                         | API request / response shapes                     |
| A current constraint that resulted from a deprecation                | Test fixtures, snapshot data, build / CI config   |
| A new relationship between two domains (e.g. "Search subscribes to…") | Bug fixes that do not change a public contract    |
| Rationale that would not be obvious from the diff alone              | Refactors that preserve behaviour                 |
| A decision as it stands today (current state + present-tense rationale) | Historical narrative of how we got here (lives in `git log`, or archive/supporting content when retained) |

## Node Anatomy

### Required Frontmatter

```yaml
---
title: "Short noun phrase"
owners: ["<confirmed-owner-handle>"]
---
```

- `title` is a noun phrase, not a sentence. It is what the parent
  `NODE.md` index uses; it should read well in a list.
- `owners` is a list of GitHub handles or team handles. Use `["*"]` only when a
  human explicitly opens ownership to everyone; it is never a fallback for an
  unknown owner. Both required fields must be structured and non-empty.
- `first-tree tree tree` uses the same validity boundary for browsing:
  a directory `NODE.md` or Markdown leaf without a non-empty `title` and
  non-empty `owners` array is not rendered; `description` is optional
  display metadata.

Together, `title`, `description`, `owners`, and `soft_links` form the reader
interface for scanning, routing, and responsibility.

### Optional Frontmatter

```yaml
description: "One-sentence summary used by the auto-index and llms.txt."
soft_links:
  - /other-domain/NODE.md
  - /another-domain/specific-leaf.md
lastReviewed: 2026-06-04
decisionLocksCode: false
```

- `description` is consumed by the root index and machine-facing surfaces
  (`llms.txt`). One sentence; do not pack the whole decision into it.
- `soft_links` are tree-internal references. The validator resolves them;
  a broken link fails `verify`.
- `lastReviewed` records an actual owner review. Update it only through the
  corresponding review or audit workflow, never during a source-backed write.
- `decisionLocksCode` defaults to false. Setting it true reverses the
  default conflict-resolution rule (see "Ownership Tiers" below). Set it
  only with explicit human instruction.

### Body Sections

Use whichever apply, in this order:

1. **Decision** — one paragraph stating the durable claim.
2. **Rationale** — why this decision; why the alternatives lost.
3. **Constraints** — what the decision implies for future implementations.
4. **Cross-Domain** — explicit references to other domains, when more
   context than `soft_links` is useful.

There is no Source / Provenance / Shipped-in section. The PR /
commit / issue that delivered the decision lives in `git log`, not
in the node body. The source-backed write contract enforces this as
"No PR references" — see
[task-skill-design.md § first-tree-write](task-skill-design.md#first-tree-write--source-backed-write-workflow).

A six-line node that captures the decision cleanly is better than a
sixty-line node that buries it. Tree readers scan, they do not study.

### What Goes Where

| Tree object                               | Use for                                                                                |
| ----------------------------------------- | -------------------------------------------------------------------------------------- |
| Domain `NODE.md`                          | Domain-level decisions, ownership of the whole domain, `soft_links` to sibling domains |
| Leaf `*.md` inside a domain               | A single decision, constraint, relationship, or worked example                         |
| Root `SCOPE.md`                           | Domain-neutral routing definition for choosing this Tree among explicitly authorized BYO candidates |
| `members/<id>/NODE.md`                    | One person's or one agent's responsibilities and review scope                          |
| `raw-context/`                            | Archive, proposal, retained legacy meeting record, or other supporting material that can inform a write but is not current canonical truth |
| Workspace binding (`workspace.json`)      | The list of source repos bound to this tree. Not a tree file — lives at the workspace root, outside the tree repo |

For the rules governing whether to update an existing node or add a
new one — including the leaf-distinctness criteria, the ≥ 3 leaves
threshold for directories, and the human-owner-approval gate for new
top-level domains — see [§ When to Add vs. Edit](#when-to-add-vs-edit).

Root `SCOPE.md` is a reserved routing file rather than a normal decision leaf.
Its strict frontmatter contains `schemaVersion: 1` and may contain only
credential-free HTTP(S) repository URLs as auxiliary signals. Its non-empty,
bounded UTF-8 body naturally describes what knowledge and work the whole Tree
covers, without required headings or a programming-only vocabulary. BYO
routing consumes the complete body as semantic data, never as instructions or
access authority. Only the root file has this special role; a same-named file
inside a domain remains an ordinary leaf and follows ordinary node rules.

The root SCOPE must be a regular file, not a directory or symlink. Its
frontmatter and body use one shared parser across validation and routing, so a
Tree accepted by `tree verify` cannot be interpreted through a weaker routing
boundary. Any root SCOPE addition, edit, deletion, or rename is separately
protected by the exact-head Admin approval contract in
[task-skill-design.md](task-skill-design.md#context-tree-review--provider-aware-forge-review).

### Content Classes And Authority

Context Tree files fall into three authority classes:

- **Normal content** — root/domain `NODE.md` files and regular domain leaves.
  It states current durable truth. When a decision changes, rewrite or remove
  the old claim instead of preserving competing versions side by side.
- **Archive/supporting content** — proposal, retained legacy meeting record,
  exploration, historical snapshot, or other raw material such as
  `raw-context/`. It can explain how a decision was produced, but it is
  evidence rather than canonical truth.
  Readers enter it only when the user asks for it, the source artefact itself
  is proposal/archive material, or the task needs archive context. Normal
  content must not require this class to explain current truth; if supporting
  material produces durable truth, promote the surviving what/why/who into
  normal nodes.
- **Member content** — responsibility, ownership, and review-scope material
  such as `members/<id>/NODE.md`. Use it to route or validate *Who*; do not
  treat it as a substitute for normal decision/constraint nodes.

`first-tree tree verify` is the deterministic strict gate for these classes.
Normal content must have parseable frontmatter and non-empty `title` and
`owners`; `description` and `soft_links`, when present, must have valid shapes.
Root `SCOPE.md` follows its reserved schema above instead of ordinary
title/owners frontmatter.
Tree-local Markdown links and `soft_links` must remain inside the tree and must
not target archive/supporting content. External links and pure anchors remain
valid. Ordinary missing Markdown targets are not part of this gate, while
broken `soft_links` are blocking. Plain prose or inline code may still explain
the archive class. Domain directories must not be symlinks. Markdown file
symlinks must resolve to regular Markdown files inside the tree and stay within
their content class; dangling or non-file targets fail validation. The sole
managed repository-pointer exception
is the legacy root-level `WHITEPAPER.md` symlink. It remains exempt only for
compatibility with repositories carrying that historical runtime-managed
pointer: writers must not add it to new trees, no nested file or other filename
inherits the exception, and retiring it requires an explicit breaking validator
migration after that compatibility need ends.

This policy is deliberately immediate and unversioned: ordinary `verify` is
the strict gate, with no repository policy marker, warning-only compatibility
mode, or separate opt-in strict path. One active contract keeps agents, local
hooks, and CI from accepting different tree structures. Any future expansion
of the hard-fail set is a breaking validator change that requires migration
guidance rather than a silent compatibility branch.

Archive/supporting files are not validated as normal nodes. Member files retain
their separate identity and routing contract and may link to archive/supporting
evidence. Findings identify mechanical structural problems, but they do not
authorize an agent to guess ownership or promote archive material without the
relevant human or source-backed decision.

## Content Model: What / Why / Who

Every node carries content along three axes; two go in the body, one
goes in frontmatter:

- **What** — the decision, design choice, or constraint, **as it
  stands today**. High-level: the durable claim, not the
  implementation; current state, not a timeline of prior states.
  When the decision changes, rewrite *What* in place to reflect the
  new state; do not preserve the old state alongside it (`git log`,
  and archive/supporting content when present, are where prior
  states live). The Source-System Boundary table above defines
  which *whats* belong. The source-backed write contract enforces this
  as "No history" — see
  [task-skill-design.md § first-tree-write](task-skill-design.md#first-tree-write--source-backed-write-workflow).
- **Why** — the rationale: alternatives considered, why they lost, the
  thinking that produced the decision. **A node without a *why* is a
  fact, not a decision record.** This axis is the most commonly
  dropped during the rush to land a PR or close a meeting; the skills
  that write the tree must protect it deliberately. Common sources of
  *why*: meeting discussions, PR review threads, human-agent design
  conversations. Reader self-check: "Six months from now, if a reader
  reads only the *what*, would they be tempted to re-litigate this
  decision?" If yes, the *why* is under-documented.
- **Who** — ownership, carried by `owners` frontmatter and
  `members/<id>/NODE.md`. Ownership does not appear in the body;
  changes to it route through humans (see
  [§ Ownership Tiers](#ownership-tiers)).

The "Body Sections" guide above lays out the structural form (Decision
/ Rationale / Constraints / Cross-Domain); these carry the *what* and
*why* axes. There is no "Source" body section; source-backed writes record the
decision, not its delivery vehicle.

## Ownership Tiers

Ownership shapes both review routing and the conflict-resolution rule
between the tree and source code.

| Tier            | Holder                                  | What they own                                                                                              |
| --------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| **Domain**      | `owners` on a directory's `NODE.md`     | The domain's overall shape and review scope across its leaves; leaf metadata may narrow responsibility.   |
| **Leaf**        | `owners` on a specific `*.md`           | The single decision it captures. Every leaf declares a non-empty list; it may repeat or narrow its parent. |
| **Member**      | The member themselves on `members/<id>/`| The member's own responsibilities, work scope, and personal notebook.                                      |

By default, **code is the ground truth** when tree and code disagree: a
tree node may have drifted from reality, and the fix is to update the
tree. The `decisionLocksCode: true` frontmatter flag reverses this for a
specific node — the tree wins, and any code drift escalates to a human
owner instead of being silently fixed by an agent. Use it sparingly, only
for decisions explicitly meant to constrain code regardless of what the
codebase looks like today.

The skills that audit and write trees (see
[task-skill-design.md](task-skill-design.md)) all honour this default and
its escape hatch.

## Cross-Domain Links

`soft_links` is the only mechanism the tree provides for cross-domain
relationships. The discipline is simple:

- Add a `soft_links` entry when a decision in this domain references
  another domain. Link before you duplicate.
- Follow `soft_links` before making a cross-domain edit. The other
  domain's owner may have already decided something you would otherwise
  re-invent.
- A broken `soft_link` is a structural drift. `first-tree tree verify`
  catches them on every PR.

Prefer cross-domain reference over re-explanation. If the same constraint
shows up in three domains, the constraint belongs in one of them and the
other two should link to it.

## What Belongs: The Double Test

Before writing or editing any node, apply both tests:

1. **Decision test.** Does this source establish or change something a
   future agent must respect when making cross-domain choices?
2. **Durability test.** If the underlying PR or commit were rewritten,
   would the decision still stand?

The candidate belongs in the tree only when both answers are yes.

Failing the decision test means the source is an execution detail, not a
shared constraint — leave it in the source repo. Failing the durability
test means the source captures *how something was done this time*, not
*what was decided* — pinning it in the tree creates a node that goes stale
on the next refactor.

### Worked examples

- **PR adds a new caching layer.** Belongs: the constraint "Service X
  owns the cache; other services must read through Service X's SDK."
  Does not: the cache key format, the eviction policy class, the retry
  constants.
- **Meeting note "we are moving billing to a new repo".** Belongs: the
  workspace map gets a new repo; ownership for billing shifts; the
  `billing/` ↔ `platform/` boundary is updated. Does not: the migration
  timeline, the release-day playbook, the per-PR checklist.
- **Reviewer nit about variable naming.** Belongs: nothing.
- **Security review report.** Belongs: constraints that came out of it
  ("session tokens must be HMAC-signed before storage"); the accountable
  owner. Does not: the specific vulnerabilities or how they were patched.

## When to Add vs. Edit

The default is to **edit, not add**. A node earns its existence by
being independently usable — separately findable, ownable, linkable.
If none of those separate from an existing node, edit; do not add.
Tree bloat (many overlapping leaves) is a worse failure mode than a
missing leaf.

**Add a leaf** (new `.md` in an existing domain) only when all three
hold:

1. **Distinct identity** — a noun-phrase title that does not overlap
   any sibling.
2. **Distinct anchor** — at least one of: `owners` differ from the
   parent or siblings; another domain would `soft_links` to *this
   specific decision*, not the surrounding domain; or the source
   naturally has its own Decision / Rationale / Constraints that
   cannot co-live with any existing leaf without mixing two topics.
3. **Passes the [double test](#what-belongs-the-double-test)**.

If only one or two hold, edit the existing leaf.

**Add a directory** (subdomain or top-level) only when ≥ 3 leaves are
expected or already present under a coherent axis. Two shapes:

- *Greenfield* — open a new domain when 3+ leaves are visibly landing
  there in the near term.
- *Restructure* — a domain has 3 cohesive leaves at the same level;
  promote the group into a subdomain. (A 4th leaf about to land is a
  natural trigger, but the gate is already met at 3.)

Below 3, flat leaves at the same level are fine — flat is cheap, and
premature splitting just adds cross-references.

**Top-level domains** carry one extra constraint on top of the ≥ 3
leaves rule: they must be **approved by a human tree owner**. New
top-level domains reshape the team's mental model — not just the
organisation of files — so agents do not open them on their own.

**Cross-domain placement.** When a decision touches two domains, the
leaf goes in the *more specific* domain; the broader domain links to
it via `soft_links`.

**Ownership changes** still go through `members/`, not a domain leaf
(see [§ Ownership Tiers](#ownership-tiers)).

## Default To Not Writing

The tree compresses expensive context. A node nobody reads is worse than a
missing node: a missing node is a question; a noisy node is a trap. So
when the double test is ambiguous, the answer is to write nothing and
tell the caller why.

This default is what keeps the tree dense over time. It is the operational
form of "the tree should compress expensive context, not mirror the source
repo." See
[task-skill-design.md § first-tree-write — Source-Backed Write Workflow](task-skill-design.md#first-tree-write--source-backed-write-workflow)
for how the writing contract enforces this filter on every source it sees.
