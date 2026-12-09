---
title: First Tree CLI Runtime Boundaries
description: "What the CLI shell owns versus what command implementations own, including exit-code conventions."
status: draft
---

# First Tree CLI Runtime Boundaries

This document defines what belongs in the CLI shell and what should be delegated
to command implementations.

## CLI Shell Responsibilities

The CLI shell owns:

- Argument parsing and global flag normalization.
- Top-level help and namespace routing.
- Environment discovery that is common to all commands.
- Global configuration loading and validation.
- Authentication/session preflight checks that are command-independent.
- Logging setup and redaction policy.
- Lazy loading of command providers.
- Exit code normalization.

## Command Provider Responsibilities

Command providers own:

- Product-specific validation and execution.
- Domain-specific help examples.
- Remote API calls and retry policy specific to the domain.
- Domain-specific machine-readable response schemas.
- Command-specific progress reporting.
- Command-specific permission checks.

## Boundary Rules

- The shell should not import heavy command providers until the selected command
  requires them.
- Providers should expose metadata for help generation without requiring full
  runtime initialization.
- Shared global flags should be parsed once by the shell and passed through a
  typed execution context.
- Providers should not write directly to process streams when an output adapter
  is available.
- Exit codes should be mapped at the shell boundary so scripts see consistent
  behavior across namespaces.

## Exit Code Sketch

| Code | Meaning |
| --- | --- |
| `0` | Success. |
| `1` | General command failure. |
| `2` | Invalid arguments or invalid command usage. |
| `3` | Authentication or authorization failure. |
| `4` | Environment or configuration failure. |
| `5` | Network or remote service failure. |
| `6` | User cancellation. |

## Open Questions

- Should command providers be loaded through static registration, dynamic
  discovery, or a hybrid registry?
- Should the CLI shell own retry defaults, or should every provider declare its
  own retry policy?
- Should exit codes above `6` be reserved for domain-specific failures?
