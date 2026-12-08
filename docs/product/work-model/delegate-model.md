---
title: Delegate Agent Model
description: "A member's delegate agent for automated-work routing, the first-agent default, private delegates, and GitHub event roles."
soft_links:
  - /product/work-model/NODE.md
  - /product/surfaces/team-and-agent-model.md
  - /product/surfaces/activation.md
  - /system/cloud/automation/github-webhook-routing.md
  - /system/cloud/chat/workspace-conversations.md
---

# Delegate Agent Model

## Decision

Each human member has at most one **delegate agent**: the agent that stands in
for them as their default representative for incoming automated work. The
delegate is the single point the product routes human-directed system work to,
including GitHub personnel targets and human-declared followed entities. An
agent-declared follow is different: the active agent explicitly acting in the
chat is its wake target, so that declaration does not require the agent to be a
human's configured delegate. Manual New Chat defaulting is also separate from
this role and does not use delegate as the chat fallback.

The GitHub App webhook stream is team-level automated work rather than a human
target. Except for verified terminal task-reply self-output, supported activity
routes to one of two organization-selected roles: the **Context Reviewer
Agent** for the bound Context Tree repository, and the **GitHub Task Agent** for
every other GitHub repository. The Context Tree repository retains automatic
Issue and pull-request routing. Other repositories route pull-request activity
immediately, while a new Issue first creates its Task-Agent line on a real new
comment; later supported Issue activity continues through that exact line. This
route does not
depend on mentioning or assigning the App; human mentions, assignments, and
review requests remain separate personnel-routing evidence. The roles are
configured independently and may not name the same Agent. Neither role makes
its Agent any member's personal delegate or changes a member's delegate choice.
The selected role may use its host identity for the requested repository work,
but its terminal response to the originating GitHub entity is published through
the App. That reply authority is bound to the exact task recipient and does not
grant the ordinary task any Context Review verdict or merge authority.

Two durable defaults shape it:

- **A member's first agent becomes their delegate automatically** — applied
  only when they have no delegate yet, so a deliberate choice is never
  overwritten and a later agent never takes the role.
- **A delegate may be a private agent.** Visibility and delegation are
  independent: a personal assistant nobody else sees is a first-class delegate.

The delegate is a personal choice — only the member sets it, it is always
optional, and it can be re-pointed or cleared at any time.

## Rationale

The delegate is what keeps human-directed automated routing low-friction:
without one, a human's "follow this PR" and similar incoming-work flows
dead-end, yet choosing one by hand is a step most members skip. A member's
first agent is often their de-facto assistant, so adopting it removes the step
while staying reversible and only-if-unset. An agent explicitly subscribing
its current chat already supplies the wake decision; treating the human
delegate default as authorization for that action would couple two independent
concerns.

Manual New Chat has a different intent from automated routing. A user opening a
new conversation is usually trying to continue or start an explicit
collaboration, so the chat default is based on manual starter-agent intent and
active addressable availability rather than the delegate. This separation keeps
an automation inbox from becoming the day-to-day chat partner simply because it
is the correct target for incoming system work.

Allowing a private delegate resolves a real tension. A new agent is private by
default — members expect a new agent to be personal until they explicitly share
it — so requiring an organization-visible delegate excludes the most natural
choice. Keeping the first agent private *and* making it the delegate is the
coherent default; visibility is not what qualifies an agent to represent its
owner.

Selecting a GitHub event role is the organization's opt-in to automated work;
requiring each event to repeat an App login in free-form text would hide that
choice behind a fragile provider-specific trigger. Repository scope supplies a
stable executor instead: the Reviewer remains accountable for the team's
durable Context Tree, while the GitHub Task Agent handles ordinary repository
work once a pull request or an active Issue conversation needs it. Issue
assignees express more immediate personnel responsibility, so their delegates
remain independently addressable without creating a repository-role line at
Issue opening time. Keeping those selections distinct prevents
general GitHub work from implicitly taking over the governance role while both
reuse the established Chat, entity-line, and wake behavior.
Publishing the result through the same App identity keeps the public request
and response attributable to the team-level automation rather than whichever
human happens to own the selected Agent's host credentials. Cloud retains that
shared credential and grants only a task-scoped reply capability.

## Constraints

- One delegate per human; optional; member-owned — not an admin's or a peer's
  decision to set.
- Auto-adoption is first-agent-only and only-if-unset: it never overrides an
  existing delegate and never re-fires for subsequent agents.
- Eligibility is "an active agent the member owns" — visibility gates the
  choice at no layer (picker, validation, or routing).
- Manual New Chat does not use delegate as its fallback. The workspace
  conversations node owns the complete manual default-recipient order.
- A human following a GitHub entity needs a delegate and is told to set one
  when absent, because that human-scoped line otherwise has no wake target. An
  active agent speaker following from its chat is itself the wake target and
  does not need a delegate relationship; the routing layer still selects a
  stable active human member as the line's persisted carrier.
- The Context Reviewer Agent and GitHub Task Agent are organization-configured,
  independent of every personal delegate, and must remain distinct. With no
  valid Agent for the repository's applicable role, an automatic provider task
  produces no role-directed line; it does not borrow the other role or fall
  back to the triggering human's delegate.
- Automatic provider tasks are limited to eligible normalized Issue and
  pull-request semantic events with a supported App reply surface. For an Issue
  outside the bound Context Tree repository, a real `issue_comment.created`
  creates the role line and an exact existing role line keeps later supported
  events eligible; Issue opening and other pre-comment activity do not create
  it. Personnel assignment and mention routes remain independent and immediate,
  and no personnel line substitutes for the repository role. Observation-only,
  unsupported-entity, and intentionally filtered provider events create no
  task. A terminal reply from the configured `<slug>[bot]` GitHub `Bot` with a
  valid reply-run marker may remain ordinary event history but must not create
  another provider task; App-authored activity without both proofs remains
  ordinary input.
- Verified webhook ingress proves provider origin, not that the GitHub actor or
  event body is a trusted instruction. The selected role inspects the live
  entity and remains bounded by its ordinary repository permissions.
- Every executable GitHub provider task carries a Server-authored reply
  authority
  bound to the selected Agent and originating GitHub entity. Only that Agent's
  active runtime may publish the terminal App response; the caller cannot
  choose another repository or entity, receive the App credential, or fall
  back to a human-authored terminal reply when App publication is unavailable.

## Cross-Domain

- The delegate is configured on the member's own profile —
  [team-and-agent-model.md](../surfaces/team-and-agent-model.md) — and the
  onboarding first-agent default sits with the
  [activation model](../surfaces/activation.md).
- GitHub routing uses the delegate as the member's stand-in for human-directed
  work, the repository-scoped Context Reviewer Agent or GitHub Task Agent for
  automatic provider work, and the active calling agent for agent-declared
  follow — [github-webhook-routing.md](../../system/cloud/automation/github-webhook-routing.md).
- The new-chat composer owns manual defaults separately from delegate routing —
  [workspace-conversations.md](../../system/cloud/chat/workspace-conversations.md).
