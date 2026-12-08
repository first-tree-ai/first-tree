---
title: First Tree CLI - Source Layout
description: "Canonical source repository layout and implementation conventions for the published first-tree CLI."
soft_links: [/system/cli/NODE.md, /system/context-management/NODE.md, /system/cloud/NODE.md]
---

# Source Layout

The canonical CLI source for this context area is the
`first-tree-ai/first-tree` repository on `main`, specifically the
published `apps/cli/` package. Local proposal directories or untracked
experiments are not source truth for the shipped CLI.

## Canonical Paths

| Path | Role |
| --- | --- |
| `apps/cli/` | Published CLI package. It builds the consumer-facing tarball and installs the `first-tree` and `ft` binaries. |
| `apps/cli/src/cli/` | Process entrypoint and thin CLI-facing wrappers. `cli/index.ts` owns Commander setup and namespace registration. `cli/output.ts` re-exports Print-layer success/failure helpers during migration. |
| `apps/cli/src/commands/` | Command registration layer. Top-level commands live beside namespace folders such as `agent/`, `chat/`, `context/`, `daemon/`, `org/`, `config/`, and `tree/`. This layer parses args, defines help, and calls reusable logic. |
| `apps/cli/src/commands/types.ts` and `command-context.ts` | Typed command-module helper layer. `CommandContext` is currently used by module-style command groups including `tree` and `context`. |
| `apps/cli/src/core/` | Reusable CLI business logic with minimal Commander coupling: channel runtime, bootstrap, daemon/service install, update flow, output, prompts, workspace/tree helpers, and client runtime glue. |
| `apps/cli/src/core/index.ts` | Barrel for core APIs that command code and selected external consumers need. |
| `apps/cli/src/index.ts` | Programmatic package entrypoint. Public CLI APIs that external consumers need must be exported here as well as from `core/index.ts`. |
| `packages/client/` | Single private Client package composed into the CLI. It owns Cloud SDK/observability, the generic local Runtime, and built-in Providers without creating additional workspace-package or distribution identities. |
| `packages/shared/` | Shared schemas, config system, channel config, and TypeScript types used by CLI, client, server, and web packages. |
| `docs/cli-reference.md` | Human-maintained index for the shipped command surface. `first-tree --help` and namespace help remain the runtime source of truth. |
| `skills/` | Repo-local Skill payloads bundled into `@first-tree/client`. `packages/client/src/runtime/first-tree-skills/installer.ts` declares the bundled Core family and resolves its packaged root; the generic Runtime owns reconciliation while each Provider implementation supplies its provider-specific target projection when invoking Runtime. There is no `tree skill` CLI for managing on-disk installs. |

## Client Package Boundary

Client internals remain one private workspace package because Cloud access,
local agent execution, and built-in provider adapters share the CLI's deployment
and distribution lifecycle. The internal split is a responsibility and
dependency boundary, not a reason to create separately versioned or published
packages. Keeping one package also preserves the CLI as the only public npm,
binary, and portable artifact.

The package has three internal layers:

- **Cloud** owns the HTTP SDK and client observability. It depends on neither
  Runtime nor Providers.
- **Runtime** owns provider-neutral connection, session, delivery, workspace,
  and Managed Skills behavior. It may use Cloud but does not depend on
  Providers.
- **Providers** owns built-in provider families and shared handler helpers. It
  does not depend on Cloud and reaches Runtime only through its contracts and
  provider-support seams.

The CLI is the composition edge: it combines the three layers and injects
Cloud observability into provider-registry logging without reversing those
dependencies. Each Provider supplies its provider-specific target projection
when invoking Runtime reconciliation. The Client root remains the compatibility
surface consumed by the CLI; internal layer subpaths make ownership explicit
without becoming new public packages.

## Implementation Convention

The source repository `AGENTS.md` records the current command-development
workflow:

1. Put reusable business logic in `apps/cli/src/core/`.
2. Put CLI registration, argument parsing, help text, and command-specific
   presentation in `apps/cli/src/commands/`.
3. Wire new top-level commands or namespaces through `apps/cli/src/cli/index.ts`.
4. Export programmatic APIs through both `apps/cli/src/core/index.ts` and
   `apps/cli/src/index.ts` when external consumers need them.
5. Put shared config schema changes in `packages/shared/src/config/`.

The context tree should mirror this separation: CLI shell contracts live under
`system/cli/`; Context Tree behavior lives under
[system/context-management/](../../context-management/NODE.md);
Cloud behavior lives under [system/cloud/](../../cloud/NODE.md)
and its subdomains.

## Historical Material

Older proposal names such as `hub`, `breeze`, `gardener`, old five-skill
layouts, and retired tree commands are historical unless the current
`apps/cli/` source and source-repo CLI reference explicitly reintroduce them.
Do not use draft proposal files to override current source behavior.
