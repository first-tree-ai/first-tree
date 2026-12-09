---
title: Agent Resources
description: "Team resources, agent overrides, effective resource rules, and runtime projection."
soft_links:
  - /product/surfaces/team-and-agent-model.md
  - /system/cloud/agents/agent-behavior-steering.md
  - /system/cloud/agents/identity.md
  - /system/cloud/automation/NODE.md
  - /system/cloud/chat/attachments.md
  - /system/cloud/github/NODE.md
  - /system/cloud/runtime/NODE.md
  - /system/cloud/runtime/landing-campaign-trial-runtime.md
  - /system/cloud/team/NODE.md
  - /system/cloud/team/tenancy-and-identity.md
  - /system/cloud/onboarding.md
  - /system/cloud/context-tree/binding.md
  - /system/context-management/external-byo-context.md
---

# Agent Resources

## Decision

Resources are Cloud-managed inputs that a team can reuse across agents. They
cover repositories, prompt fragments, skills, and MCP server definitions. The
team manages the resource catalog; each non-human agent receives an effective
resource set derived from team defaults plus agent-level overrides.

Resources are product objects first. Runtime configuration is the projection of
those objects into the format a Client can execute.

Team repository resources do not authorize External BYO Context. A member's
external Claude Code or Codex session receives Team candidates only from its
explicit global, directory, or session-only grants plus live Team membership
and Context Tree readiness. Repository URLs in a root SCOPE definition may help
semantic task routing, but they do not create a grant or authorize access. This
separation lets provider directories contain zero, one, or many source
repositories without turning the session into a First Tree Agent, applying an
agent-level resource binding, or granting clone credentials.

## Resource Model

The resource types are `repo`, `prompt`, `skill`, and `mcp`. A team-scoped
resource may be `recommended` or `available` by default:

- `recommended` resources apply to eligible agents unless an agent explicitly
  disables or replaces them.
- `available` resources are visible but require an explicit agent-level include.

Resources also carry lifecycle status such as active, stale, or retired. Retired
resources should remain explainable for history and usage review, but they are
not new defaults.

The source of a Team Skill is one complete Skill directory stored as an
immutable attachment bundle. The bundle is authoritative; the Resource keeps
the reusable team identity and a derived name, description, and instruction
projection for catalog and compatibility reads. Supporting files remain in the
bundle instead of being flattened into relational rows.

Replacing a Team Skill bundle updates the same Resource, so existing agent
choices continue to follow it. The catalog does not create or pin separate
Team Skill versions.

Current design keeps agent-scoped resources narrow: agent-scoped repository
resources cover per-agent repo additions that are not promoted to the team
catalog. Other resource types should normally be team resources or inline prompt
overrides until their governance model is expanded.

Landing campaigns do not project their skill through the resource path. The
campaign's skill lives in an external repository that the trial agent clones at
session time and runs directly; it is not materialized, bound, or version-pinned
as a Cloud resource, so the user organization never gains an editable
team-catalog copy. The one campaign resource that is agent-scoped is a managed
trial guardrail prompt bound to the trial agent; skill delivery itself stays
outside the resource model. See
[landing-campaign-trial-runtime.md](../runtime/landing-campaign-trial-runtime.md).

## Management Surfaces

The team resource catalog belongs to the org settings surface. Any active org
member may read the catalog where product access allows it; writes to team
resources are admin-controlled.

Team repository resources live in **Code repositories** on Settings →
Repositories. The separate Settings → Context Tree entry owns the Team's single
Context Tree binding, automatic review, and coding-agent access. Both concepts
are repository-backed workspace inputs, but they do not share state: Code
repositories is the plural Team resource catalog, while Context Tree is one
organization binding with its own review and access lifecycle. Keeping each in
an independently named Settings destination preserves that ownership boundary.

The code catalog accepts repositories from GitHub, GitLab, or another Git
server; its availability and runtime projection do not depend on a GitHub App
or GitLab webhook connection. Provider connections stay under Settings →
GitHub & GitLab and own event, identity, and webhook routing, not repository
membership or clone authority. Private clone access comes from Git credentials
on each agent computer. Prompt, skill, and MCP resources remain under Settings
→ Resources.

An admin may create a Team Skill by pasting `SKILL.md`, uploading a Skill file
or bundle, or choosing a complete Skill folder. These inputs converge on the
same bundle model and server-side Skill validation; the catalog derives the
Skill identity and presentation from `SKILL.md` rather than accepting parallel
editable copies.

The Agent Detail UI presents effective non-prompt resources across two tabs so
users understand what the agent can use: **Tools & skills** lists skills and MCP
integrations, and **Repositories** lists code repositories alongside the
read-only org context tree (both are workspace content the agent reads).
`resources` remains the system model name. Prompt resources are managed in the
Agent Detail **Instructions** tab because they change the agent's instruction
stack rather than its available tools. Repositories is shown only to agent
managers; Tools & skills stays visible read-only to non-managers. Human agents
do not need runtime resources and should not show these configuration surfaces.

Impact preview and usage surfaces exist to answer "who would this change
affect?" before an admin changes a recommended resource.

## Effective Resource Rules

An agent's effective resource set is resolved from:

- team recommended resources;
- team available resources explicitly included for the agent;
- agent-scoped extras;
- explicit disables and replacements;
- inline prompt overrides.

Agent bindings should record only explicit choices. Absence of a binding means
the agent follows the team default. Multiple binding rows may compose when the
resource type supports multiple entries, such as repositories or prompt
fragments.

`replace` is reserved for cases where an agent should use a different resource
or inline prompt instead of the default. It should not become a general-purpose
mutation path for the team catalog.

## Template Import Boundary

Official Agent Templates are global starting definitions, not Team Resources
and not a second runtime configuration system. Applying a Template imports its
Instructions, complete Skill bundles, and MCP definitions as Team `available`
Resources and creates explicit bindings for the target agent. The runtime then
uses the ordinary effective-resource projection; it does not read the Template
catalog directly.

Global Template content must remain safe to materialize into an arbitrary Team.
Template MCP definitions cannot carry Team-specific credentials or secret-
bearing connection parameters. Their identities also follow the runtime's
canonical, case-insensitively unique name model so materialization cannot
collapse distinct components onto one runtime identity. Template Prompt
fragments remain subject to the assembled-briefing hard guard rather than
accepting generated runtime briefings as source instructions.

Before any Team imports a Template, each complete Skill bundle referenced by
the official definition is still a discoverable consumer in the shared
attachment lifecycle. The bundle remains protected while that reference
exists. After the last Template or Resource reference is released, a remaining
message reference subjects the payload to the 14-day conversation-retention
rule; without one, shared release and orphan cleanup applies.

Import is one-time rather than a continuing subscription. Imported Resources
are owned and editable under the Team's normal catalog rules, and a later agent
in the same Team reuses the Team's current imported copy instead of creating a
duplicate or overwriting Team changes. Origin metadata on both the Resource and
the generated binding preserves the Template/component relationship for
source display, Team-local reuse, and precise removal. It does not trigger
automatic synchronization.

An authorized agent-create action or direct agent-manage API action may
materialize the official Template components and bind them without granting the
caller general Team Resource write authority. The current Web Agent Detail
intentionally exposes only provenance and removal, not the adoption half of
that agent-manage authority; user-facing Template adoption enters through agent
creation. Backend mutation authority is not a promise that every management
surface provides a Template picker. Subsequent direct maintenance of the
imported Resources remains admin-controlled.

Removing a Template from one agent removes only that Template's generated
bindings for that agent. It does not delete the Team Resources, disturb another
agent's bindings, or remove a binding the user created independently.
Retirement, invalidity, or unavailability of the official Template therefore
blocks a new import at the narrowest boundary but does not break an agent that
already runs from valid Team Resources.

## Official Template Catalog Governance

One explicitly designated Publisher Team governs the global official Template
catalog. Catalog maintenance is not a global account role: the caller must be a
current active admin of that Team, checked from live Team membership. If no
Publisher Team is designated, catalog mutation is unavailable rather than
falling back to a broader or implicit authority.

The Publisher Team owns the immutable attachment objects used by official Skill
bundles. A catalog write accepts a complete Publisher-owned Skill bundle,
validates it through the ordinary Skill rules, and derives the durable Skill
identity and presentation from that bundle. This keeps the official definition
and later Team import on the same complete-directory model without trusting a
parallel client-authored Skill projection.

Official definitions move through a narrow lifecycle:

- creation produces an internal draft;
- publishing activates a fully valid definition and makes its stable slug part
  of the public identity;
- an active definition may change its public presentation and components for
  future imports, but its slug does not change and existing Team copies are not
  scanned or rewritten;
- retirement is terminal for that definition and may point users to a distinct
  active replacement.

Catalog mutations reject stale edits instead of silently overwriting a newer
publisher decision. Removing or replacing an official Skill bundle releases
only that catalog reference. Other live Team Skill Resource or Agent Template
references continue to protect the bundle without an age limit. If none remain,
a message reference subjects the payload to the 14-day conversation-retention
rule; without one, shared release and orphan cleanup applies.

Public discovery exposes only valid active definitions. Direct public detail
may also explain a retired definition and its safe replacement so an existing
responsibility remains understandable. Drafts remain private to Publisher Team
administration. Every public response is an explicit safe projection of
identity, lifecycle, purpose, audience, value, and summarized capabilities; it
never exposes component payloads, Prompt source, Skill attachment identity or
contents, or MCP connection details. A malformed or unavailable active
definition fails closed from public use instead of leaking raw catalog state,
while a retired definition's safe historical description does not depend on
its old Skill bytes remaining importable.

## Runtime Projection Boundary

The resolved resource set projects into runtime configuration such as
predeclared repositories, prompt append content, resource skills, and MCP
servers. The resources node owns the governance and resolution semantics. The
runtime domain owns declaring repositories, injecting prompts, reconciling
Skills, starting MCP integrations, and surfacing execution failures.

Effective Team Skills share the Client's Managed Skill projection with bundled
Core Skills, but Cloud remains their catalog and resolution authority. The
runtime input retains the Resource's derived inline projection for rolling
compatibility and adds an immutable attachment descriptor for bundle-backed
Skills. The Client resolves that descriptor through the authenticated
attachment boundary and materializes the complete directory into the active
provider-native target. A present descriptor is authoritative: supporting
files come from the bundle, and the Client does not replace an unavailable
bundle with a divergent inline-only Skill.

The runtime distinguishes an authoritative, versioned resource snapshot from
configuration unavailability: only a current authoritative snapshot may add,
change, or revoke Team targets, while an unavailable or older snapshot
preserves digest-verified last-known-good Team Skills. This trades immediate
revocation during a control-plane outage for protection against an empty
fallback being mistaken for an administrative removal.

Validation should fail or degrade at the narrowest useful boundary. A malformed
resource should be explainable as unavailable in the effective resource view,
while runtime-specific recovery remains with the runtime implementation.
For a bundle-backed Skill, the bundle must belong to the same organization and
remain ready in the shared attachment lifecycle; an invalid or missing bundle
reference makes that Skill unavailable rather than falling back to a divergent
inline copy.

## Migration And Compatibility

Legacy team source repositories and per-agent runtime config entries are
migrated into resources and agent bindings where possible. Compatibility CLI
commands that appear to edit per-agent repos or prompt append should write
through the resources model. Legacy per-agent MCP writes are no longer the
preferred mutation path; MCP configuration belongs to team resources until a
secret-management model exists.

Legacy inline Skill resources remain readable while their payloads are
converted into complete attachment bundles. Once a Resource has a bundle, that
bundle is authoritative.

## Current Boundaries

Resources currently do not define a complete personal-resource system, resource
marketplace or public contribution workflow, automatic Template update system,
skill runtime, MCP secret vault, or mandatory-resource enforcement. Resources
own both the governed official starting definition and the Team-maintained
execution copies imported from it; the product Team And Agent Model owns the
Template's public product meaning and responsibility-first user model.
