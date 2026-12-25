---
title: CI/CD Design
description: "CI/CD design principles and workflow structure for the first-tree open-source project."
soft_links: [/open-source/NODE.md, /open-source/repository-structure/NODE.md]
---

# CI/CD Design

This document records the CI/CD design currently used by
[`first-tree-ai/first-tree`](https://github.com/first-tree-ai/first-tree).
It is a repository-specific reference for open-source merge safety, behavioral
validation, artifact publishing, and release automation.

Primary source files:

- [`.github/workflows/ci.yml`](https://github.com/first-tree-ai/first-tree/blob/main/.github/workflows/ci.yml)
- [`.github/workflows/docker.yml`](https://github.com/first-tree-ai/first-tree/blob/main/.github/workflows/docker.yml)
- [`.github/workflows/publish-npm-package.yml`](https://github.com/first-tree-ai/first-tree/blob/main/.github/workflows/publish-npm-package.yml)
- [`package.json`](https://github.com/first-tree-ai/first-tree/blob/main/package.json)
- [`apps/cli/package.json`](https://github.com/first-tree-ai/first-tree/blob/main/apps/cli/package.json)
- [`packages/shared/package.json`](https://github.com/first-tree-ai/first-tree/blob/main/packages/shared/package.json)
- [`turbo.json`](https://github.com/first-tree-ai/first-tree/blob/main/turbo.json)
- [`Dockerfile`](https://github.com/first-tree-ai/first-tree/blob/main/Dockerfile)
- [`scripts/check-migrations.mjs`](https://github.com/first-tree-ai/first-tree/blob/main/scripts/check-migrations.mjs)
- [`packages/server/drizzle/artifact-hashes.json`](https://github.com/first-tree-ai/first-tree/blob/main/packages/server/drizzle/artifact-hashes.json)
- [`.github/workflows/website-changelog-rebuild.yml`](https://github.com/first-tree-ai/first-tree/blob/main/.github/workflows/website-changelog-rebuild.yml)

## Why CI/CD Matters for Open Source

Open-source projects need CI/CD because maintainers cannot rely on private
context, contributor machines, or manual release steps to preserve project
quality. The pipeline is the public contract that keeps the repository
trustworthy.

For `first-tree`, CI/CD serves five practical goals:

- Protect the credibility of `main` by reducing the chance that external
  contributions introduce regressions.
- Turn local contributor checks into automated gates so maintainers spend less
  time manually reproducing routine validation.
- Apply one quality standard across a multi-surface repository: CLI, server,
  web, shared packages, shipped skills, documentation, and packaging.
- Publish staging and production npm packages and Docker images from consistent
  refs, avoiding manual version, channel, and artifact drift.
- Shorten the release feedback loop with deployment wiring and notifications,
  while keeping observability failures separate from artifact correctness.

## Workflow Overview

| Workflow | Triggers | Responsibility |
|---|---|---|
| `CI` | Push to `main`, pull request, manual dispatch | Enforces branch naming, detects changed paths, validates skills, runs lint, build, typecheck, tests, migration checks, and legacy-name guards. |
| `Docker` | Push to `main`, tags matching `v*`, manual dispatch | Builds and pushes the GHCR image, deploys `main` pushes to CapRover production, and sends a Feishu notification. |
| `npm Publish` | Successful `CI` workflow on `main`, tags matching `v*`, manual dispatch | Publishes staging and production CLI packages and contains an alpha publish path for `@first-tree/shared` when that package is public. |
| `Portable Assets` | Published-channel CLI release refs | Builds portable Node CLI tarballs, publishes immutable versioned artifacts plus channel manifests, and updates the CloudFront-backed installer entry points. |
| `Website Changelog Rebuild` | Release published | POSTs the website's Vercel deploy hook so first-tree.ai re-prerenders `/changelog` and refreshes the sitemap freshness signal. |

## CI: Merge Safety

The `CI` workflow is the repository's deterministic merge gate. It is designed
to catch routine regressions cheaply and consistently before code reaches
`main`.

The PR branch-name gate requires contributor branches to start with one of:

```text
feat/
fix/
refactor/
test/
docs/
chore/
merge/
```

Auto-generated `hub-session-*` branches are skipped because they are created by
the in-tree hub agent runtime instead of by the contributor. This preserves the
human branch naming convention without blocking agent-created PRs on a name the
agent did not choose.

The change-detection job uses `dorny/paths-filter` to separate broad `code`
and `skills` signals from a conservative CLI dependency signal. The CLI signal
covers the CLI itself and inputs that can affect it indirectly: the Client and
Shared workspaces, shipped skills, shared scripts and patches, root dependency,
build, and type configuration, and workflow configuration. Server- or Web-only
changes therefore skip the expensive CLI unit shards, while shared runtime or
repository-wide inputs still require them. The broader code signal continues
to govern Server, Client/Web, and release-pack validation, and pushes to `main`
preserve those coarse safety checks.

Runtime and dependency reproducibility are handled by Node 22, pnpm, and
`pnpm install --frozen-lockfile`. The root package, the published CLI
(`apps/cli`), and the bundled `packages/client` all require Node
`>=22.13.0`, and the workspace uses `pnpm@10.12.1`, so the CI runner
matches the supported contributor baseline rather than resolving
dependencies opportunistically. The `22.13` floor is a First Tree package
and workspace support boundary: repository tooling, the published package
metadata, and local diagnostics should advertise the same minimum so
contributors and users see one coherent requirement. Individual production
dependencies may support broader Node ranges, but they do not lower the
supported First Tree baseline. The single private exception is
`packages/skill-evals`, which stays at `>=22.16.0` because its devDeps
(notably `@types/node@^22.16`) genuinely need the newer minor; the
exception is contained to dev-only tooling and does not gate the
published install path.

Lint and each test group restore Turborepo's `.turbo` cache with job-scoped
keys. This avoids cache writer races and keeps independently running resource
profiles from uploading one combined test cache.

Tests run as parallel, resource-isolated groups with one stable `Test` fan-in
gate. Server owns the Postgres 17 service and uses two workers with an
independent database per worker. Client, Web, Shared, QA, and skill-eval suites
share a controlled-concurrency group. CLI unit tests use two independent
runners with deterministic, disjoint file shards that together cover the full
suite. Each shard keeps one worker, bounded sequential batches, and isolated
memory-heavy files because the full CLI suite can otherwise exhaust a worker
heap. CLI release-pack smoke runs in parallel with the unit shards while
retaining its broad code-change and push cadence. The Client/Web group, CLI
shards, and release smoke build the workspace artifacts they exercise.

The fan-in gate evaluates each job against whether it was required. It accepts
only path-directed intentional skips and fails on failures, cancellations, or
unexpected skips, while preserving the repository's stable required `Test`
check as the internal topology evolves. Server, Client/Web, and release-pack
smoke keep broad code-change and `main`-push coverage. CLI unit shards are
required only when the conservative CLI dependency signal matches. This
targeted exception avoids repeated multi-minute CLI cache misses for unrelated
Server or Web changes while protecting against false greens through deliberately
wide dependency coverage and deterministic gate semantics. Package-level
pruning is not generalized to the other test groups; changes to the CLI scope
must continue to account for shared configuration and indirect workspace
dependencies.

The migration job always runs, even when a PR does not touch server code. This
is important because branch protection may not require PRs to be up to date
with `main`; two concurrent PRs can otherwise generate colliding Drizzle
migration indexes and still merge cleanly. The migration guard checks that:

- `packages/server/drizzle/meta/_journal.json` is well-formed and contiguous.
- Journal entries and on-disk `.sql` files agree.
- `packages/server/drizzle/LATEST` matches the latest journal tag, forcing a
  deterministic merge conflict when two PRs race to append migrations.
- Snapshot files remain linear and point to valid parents.
- Every published `.sql` file and snapshot matches the SHA-256 recorded in
  `packages/server/drizzle/artifact-hashes.json`. The guard also reads
  the manifest from `origin/main`, so changing a historical artifact or its
  recorded hash requires an explicit, reviewed PR; there is no silent skip
  or environment-variable bypass. Exceptional repairs go through that same
  visible manifest change, paired with a new migration when schema semantics
  need to change.
- New PR migrations have indexes greater than the maximum index on
  `origin/main`.

To generate a migration, run `pnpm --filter @first-tree/server db:generate`.
Drizzle writes the new `.sql`, snapshot, and `_journal.json` entry, then
`scripts/sync-migration-head.mjs` updates `LATEST` and appends SHA-256 entries
for every generated `.sql` and snapshot to
`packages/server/drizzle/artifact-hashes.json`. The sync step is additive: it
never rewrites or removes an existing hash. If historical bytes no longer
match or a manifest entry has no file, `db:generate` fails and the repository
needs an explicitly reviewed repair procedure instead of a silent override.

The legacy-name guard prevents regressions to retired CLI, environment variable,
and product naming. It blocks the retired hub-era command syntax, its
environment variable prefix, the retired package name outside documented
allow-lists, and the retired three-word product name outside the migration
documentation exceptions.

## Docker: Build, Publish, and Deploy

The Docker workflow builds the SaaS server image and publishes it to GHCR. It
uses branch, semver, and commit-derived tags, and it always adds an immutable
`${{ github.sha }}` tag for traceability.

The Dockerfile uses four stages:

- `deps`: installs dependencies with pnpm using dependency-layer caching.
- `build`: builds `@first-tree/shared`, `@first-tree/server`, and
  `@first-tree/web`.
- `prod-deps`: installs production dependencies only.
- Runtime: copies production dependencies, compiled server/shared artifacts,
  Drizzle migrations, and the web SPA into a Node 24 Alpine image.

The image intentionally includes only the packages needed by the SaaS server
runtime: shared, server, and web. The CLI is not copied into the server image
as an application artifact.

The workflow still reads `apps/cli/package.json` during the Docker build. It
passes that version as the `COMMAND_VERSION` build argument, which becomes
`FIRST_TREE_COMMAND_VERSION` inside the image. That gives a freshly built server
image an initial advertised CLI version that matches the in-tree CLI package
version before the runtime npm-registry poller takes over.

On push to `main`, the workflow deploys the immutable GHCR SHA tag to the
CapRover `production` environment. The deployment step is the artifact-critical
operation. Feishu notification is treated as observability: a missing webhook,
download failure, extraction failure, or send failure emits a warning and does
not mask the deployment result.

## npm Publish: Channel-Safe Release Automation

The npm workflow publishes from immutable or CI-produced refs instead of local
maintainer machines. It uses `id-token: write`, Node 24, and `npm@^11.5.1` to
support npm trusted publishing.

Production CLI publishing is tag-gated. The prod job only runs for a pushed git
tag and validates all of the following before publishing:

- The ref type is `tag`.
- The tag name matches `vX.Y.Z`.
- `apps/cli/package.json` has the source-tree package name `first-tree-dev`.
- The tag version matches `apps/cli/package.json` exactly.
- The package version is stable semver.
- The tag commit is an ancestor of `origin/main`.
- `first-tree@X.Y.Z` is not already published to the npm registry.

After validation, the job rewrites `apps/cli/package.json` and
`apps/cli/src/build-info.ts` inside the ephemeral CI workspace only. The source
tree identity is `first-tree-dev`; the publish identity becomes `first-tree`
with `first-tree` and `ft` binaries and channel `prod`. The job then installs
with `--no-frozen-lockfile`, because the local package-name rewrite changes the
lockfile resolution in the runner, runs check, build, and typecheck, and
publishes `first-tree@X.Y.Z` with npm dist-tag `latest`.

Staging CLI publishing runs after successful `CI` completion on `main` or from
a manual dispatch on `main`. For `workflow_run` events it only runs when the
triggering run was a `push` from this repository to the default branch. Both
event paths check out the trusted default branch, verify that the triggering
SHA (`workflow_run.head_sha` for CI runs, the dispatch's `github.sha` for
manual runs) is on that branch, and detach to it before building, so a manual
run whose branch advances before checkout still packages its original dispatch
commit. It keeps the source-tree identity as `first-tree-dev`, and rewrites only
the ephemeral runner workspace to publish `first-tree-staging`.

The staging version is computed from the current stable base by bumping the
patch number before attaching the prerelease suffix:

```text
X.Y.(Z+1)-staging.<github_run_number>.<github_run_attempt>
```

That ordering keeps staging semver above the currently stable CLI while still
remaining on the staging package identity. A production CLI cannot accidentally
consume this artifact by package name, and server-driven updates still have a
version that represents the upcoming release line. The staging package is
published with dist-tag `latest` on `first-tree-staging`.

The shared package job defines an alpha publish path for `@first-tree/shared`.
It computes a next-patch alpha version:

```text
X.Y.(Z+1)-alpha.<github_run_number>.<github_run_attempt>
```

When `packages/shared/package.json` is `private: true`, the job records
`publish=false` and exits without publishing. If the package is made public,
the job sets the alpha version in the ephemeral workspace, installs with the
frozen lockfile, builds, and publishes with npm dist-tag `alpha`. The shared
alpha job uses the same trusted-default-branch trigger and provenance checks as
staging.

All publish jobs send Feishu notifications for visible release feedback. A
missing webhook or notification failure is reported as a warning; artifact
correctness checks remain hard failures.

## Portable Assets: Self-Contained CLI Distribution

Portable assets extend the CLI release surface without replacing npm package
publishing. They package the channel CLI with a portable Node runtime for the
supported macOS and Linux architecture matrix, then publish the resulting
tarballs, manifests, and SHA256SUMS to the download distribution plane.

CI remains the release authority. S3 and CloudFront are storage and delivery
surfaces, not places where maintainers repair or rewrite release identity. A
versioned portable artifact is uploaded to an immutable version path and must
not be overwritten. Channel-level entry points such as the installer and latest
manifest are mutable, short-cache pointers that can advance or roll back to an
already-published immutable version.

The publish order is part of artifact correctness: upload all versioned
tarballs, manifests, and checksums first; verify they are readable through the
download endpoint; then update the channel latest manifest and installer entry
point. A failed upload must not expose a latest manifest that points to
incomplete release assets.

## Website Changelog Rebuild: Release → Site Freshness

The `Website Changelog Rebuild` workflow
([`website-changelog-rebuild.yml`](https://github.com/first-tree-ai/first-tree/blob/main/.github/workflows/website-changelog-rebuild.yml))
establishes a durable cross-repo relationship between this repository's
releases and [first-tree.ai](https://first-tree.ai): publishing a GitHub
Release POSTs the website's Vercel deploy hook (stored as a repository secret)
and triggers a production rebuild of the site.

Why a rebuild at all: [first-tree.ai/changelog](https://first-tree.ai/changelog)
renders releases two ways. A client-side fetch of the GitHub Releases API
makes new releases visible to humans instantly with no deploy. The rebuild
exists for crawlers — at build time the website prerenders the release
entries into static HTML and stamps the sitemap's `<lastmod>` for
`/changelog` from the latest release date, so crawlers that do not execute
JavaScript see fresh content. Release notes are therefore rendered as static
page content: keep titling releases `vX.Y.Z — Title` with `## Highlights` /
`## Notable fixes` markdown sections.

Failure modes are intentionally soft. The workflow runs with
`permissions: {}` (it only POSTs an external hook) and fails loudly if the
secret is missing. If the GitHub API is unreachable during the website
build, the page falls back to skeleton + client-side rendering and the
sitemap omits the `<lastmod>` tag — nothing breaks, freshness just degrades
to the previous behavior until the next successful build.

## Design Principles

- Keep PR gates deterministic and cheap.
- Publish from immutable refs, not local maintainer machines.
- Rewrite package identity only in ephemeral CI workspaces.
- Use channel-specific versioning and package identity to prevent staging and
  production cross-contamination.
- Keep portable artifacts on the same channel/version model as npm packages,
  with install mode selecting only the local update executor.
- Make deploy artifacts immutable and traceable by commit SHA.
- Prefer warnings for observability side effects, but failures for artifact
  correctness.
