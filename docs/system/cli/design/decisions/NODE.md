---
title: First Tree CLI Decision Records
description: "Index and naming format for stable First Tree CLI design decision records."
---

# First Tree CLI Decision Records

Use this directory for design decisions that should remain stable across future
CLI implementation work.

## Naming

Decision records should use this format:

```text
NNNN-short-description.md
```

Example:

```text
0001-use-lazy-command-loading.md
```

## Template

```markdown
---
title: <Decision Title>
status: proposed
---

# <Decision Title>

## Context

Describe the CLI design pressure, constraints, and alternatives.

## Decision

State the decision in direct language.

## Consequences

List the tradeoffs, follow-up work, and compatibility impact.

## Open Questions

List unresolved details that do not block the decision.
```

## Status Values

- `proposed`: The decision is under discussion.
- `accepted`: The decision is the current design direction.
- `superseded`: A newer decision replaced this one.
- `rejected`: The option was considered and intentionally not selected.

## Records

| Record | Status | Purpose |
| --- | --- | --- |
| [0001-agent-scoped-context-tree-binding-read.md](0001-agent-scoped-context-tree-binding-read.md) | accepted | Read-only CLI command direction for reporting the current agent organization's Context Tree binding status. |
