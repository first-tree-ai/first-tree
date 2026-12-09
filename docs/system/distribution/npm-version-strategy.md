---
title: npm Version Strategy
description: "npm package identity, versioning, and release channel strategy for first-tree."
soft_links: [/open-source/NODE.md, /system/distribution/cicd.md]
---

# npm Version Strategy

This document records the long-term npm package identity, versioning, and
release channel strategy for the `first-tree` CLI. It supplements
[cicd.md](cicd.md), which describes the full workflow mechanics.

## Why Version Strategy Matters

The npm version strategy exists to keep release semantics stable across
maintainers, CI, users, documentation, and server-driven update behavior. It
solves five practical problems:

- Stable users must not be upgraded to preview or staging artifacts by
  accident.
- Local maintainer publishing must not drift from the intended package
  identity, binary names, release channel, or npm provenance model.
- CLI auto-update behavior, the server-advertised CLI version, public
  bootstrap/update documentation, and GitHub release tags must share the same
  version meaning.
- Staging must be publishable at high frequency without contaminating the
  production release and update path.
- npm's immutable published-version constraint should be a release safety
  boundary, not something maintainers try to repair after a bad publish.

## Package Identity Model

The source tree package identity is `first-tree-dev`. This is the local
development and CI rewrite source state. Keeping the repository in a development
identity avoids mixing local workspaces with the real production npm package
identity.

The production package identity is `first-tree`. It is the npm package identity
used by CI publishing, stable package metadata, and existing npm-mode update
execution. Hosted production fresh installs use the channel portable installer,
not `npm install -g first-tree`.

The production CLI binaries are `first-tree` and `ft`.

The staging package identity is `first-tree-staging`. It is the npm package
identity used by CI publishing, staging package metadata, and existing npm-mode
update execution. Hosted staging fresh installs use the staging portable
installer, not `npm install -g first-tree-staging`.

The staging CLI binaries are `first-tree-staging` and `fts`.

Channel isolation is based first on package identity, not only on npm dist-tags.
Dist-tags are useful resolution labels within a package identity, but they are
not the only boundary between production and staging. A production npm-mode
client resolving `first-tree` should not be able to consume a staging artifact
merely because a dist-tag moved.

## Production Release Strategy

Production releases are published only from immutable `vX.Y.Z` git tags.

The tag version must be a stable SemVer version. It must use the plain `X.Y.Z`
shape and must not include a prerelease suffix.

The production tag and source package version must agree exactly:

- The git tag must be `vX.Y.Z`.
- `apps/cli/package.json` must contain version `X.Y.Z`.

The tagged commit must be in the `origin/main` history. This prevents stable
releases from being cut from commits that were never merged to the mainline.

If `first-tree@X.Y.Z` already exists in the npm registry, CI must not attempt
to republish it. Published npm versions are immutable and must be treated as
consumed release coordinates.

Production publishing uses npm trusted publishing from CI. The CI release job
rewrites the ephemeral workspace to the production package identity, publishes
to `first-tree`, and assigns the `latest` dist-tag within that package identity.

A production release means the version is acceptable for production portable
artifacts, existing npm-mode updates, public bootstrap/update documentation,
GitHub release tags, and automatic update paths that target stable users.

## Staging Release Strategy

Staging releases are published automatically after successful CI on `main`.
They may also be published through an intentional manual dispatch.

Staging versions use a next-patch prerelease form:

```text
X.Y.(Z+1)-staging.<github_run_number>.<github_run_attempt>
```

The version advances to the next patch before adding the prerelease suffix
because `X.Y.Z-staging.*` is lower than `X.Y.Z` in SemVer. That shape is a
prerelease of the already-stable version and is not suitable as a preview of
work after the current stable release.

`X.Y.(Z+1)-staging.*` is higher than the current stable `X.Y.Z` but lower than
the future stable `X.Y.(Z+1)`. This expresses the intended release line while
preserving normal SemVer ordering.

Staging publishes to the independent `first-tree-staging` package identity.
This prevents the production CLI, stable update path, and stable package
consumers from receiving staging artifacts.

A staging release means the version is a preview of what may enter the next
stable release. It is appropriate for testing and integration validation, but
it is not a production-ready release signal.

## Historical Prerelease Channels

Historical npm dist-tags such as `alpha` or `nightly`, if present in the npm
registry, should be treated as historical channels. They must not be used as
the basis for current public onboarding, default install guidance, or automatic
update behavior.

Preview releases should not continue to be published under the production
`first-tree` package identity unless the release model is intentionally changed.
The current strategy keeps previews under `first-tree-staging` so package
identity separates staging from production before dist-tags are considered.

If `alpha`, `nightly`, or another prerelease channel is reactivated in the
future, the project must first define all of the following and then update this
document:

- Package identity.
- Dist-tag behavior.
- Public install guidance.
- Automatic update behavior.
- CI workflow ownership and trigger rules.

## CI Workspace Rewrites

The source tree remains `first-tree-dev`. Maintainers should not need to edit
the package name locally before publishing, and release package identity changes
must not be committed back to `main`.

CI performs package rewrites only inside an ephemeral runner workspace.

For production publishing, the rewrite target is:

- Package name: `first-tree`.
- Binary names: `first-tree` and `ft`.
- Channel metadata: `prod`.

For staging publishing, the rewrite target is:

- Package name: `first-tree-staging`.
- Binary names: `first-tree-staging` and `fts`.
- Channel metadata: `staging`.

The rewrite exists to make the publish artifact match the intended public
package identity while keeping the repository's source state development-safe.
The rewrite must stay a CI concern and must not become a local maintainer
pre-publish step.

## Release Invariants

- Stable versions must be plain `X.Y.Z`.
- Production publishes must come from immutable `vX.Y.Z` tags.
- Staging versions must be next-patch prerelease versions.
- Package identity separates channels before dist-tags do.
- CI trusted publishing is the release authority, not local maintainer
  machines.
- Already-published npm versions are immutable and must not be reused.
- Notification failures are warnings; version and package correctness failures
  are hard failures.

## Recommendations

- Keep the `latest` dist-tag on the `first-tree` package reserved for stable
  npm-mode updates and package consumers.
- Keep the `latest` dist-tag on the `first-tree-staging` package reserved for
  staging npm-mode updates and package consumers.
- Avoid using `first-tree@alpha` or `first-tree@nightly` in public docs unless
  those channels are intentionally reactivated.
- For stable releases, bump the CLI version in source, merge to `main`, create
  the exactly matching `vX.Y.Z` tag, and let CI publish.
- Keep package identity, binary names, release tags, the server-advertised CLI
  version, and public bootstrap/update documentation aligned.
- See [cicd.md](cicd.md) for full workflow mechanics.
