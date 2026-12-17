---
title: "Adding a BYO Context provider"
description: "Reference for extending the BYO Context provider set beyond claude-code and codex."
---

# Adding a BYO Context provider

Reference for extending the BYO Context provider set beyond `claude-code` and `codex`. Written while triaging #2463; the decisions below were made by the maintainer.

## Vocabulary

The BYO provider ids are a single Zod enum in `packages/shared/src/schemas/context-integration.ts`:

`CONTEXT_INTEGRATION_PROVIDERS` → `contextIntegrationProviderSchema` → `ContextIntegrationProvider`

Managed runtime ids are a **separate** vocabulary (`runtimeProviderSchema` in `packages/shared/src/schemas/runtime-provider.ts`). `opencode`, `pi`, and `deepseek-harness` are already first-class managed providers, which is why the BYO gap is visible.

A provider id must be identical in both vocabularies when the same agent is supported on both surfaces. `omp` is a product name for `pi`; it is not a wire id.

## Four places that hard-code the provider set

Adding a provider is not "add a driver". These four sites each carry their own provider list and all must move together:

1. **Shared schema enum** — the source of truth. Widening it widens every derived type, but surfaces that enumerate providers by hand do not follow automatically.
2. **CLI driver factory** — maps a provider id to a driver implementation. The command help text ("claude-code or codex") is a separate literal that also needs updating.
3. **Release manifest and verification** — each provider needs a `adapterVersion`, `adapterDigest`, and `minimumVersion` in the manifest. The verifier iterates the provider list to check adapter digests and plugin shape, and the bundle digest is computed from that same list, so the digest must stay reproducible after extending it.
4. **Release payload build** — the bundle builder carries the provider list, per-provider adapter versions, per-provider plugin-bundle writers, and the per-provider minimum-version mapping. Each provider gets its own adapter directory and plugin bundle in the payload.

Other surfaces that enumerate providers by hand: the Server Setup handoff route (authors the exact provider command and a provider-specific working-directory instruction) and the Web BYO setup prompt renderer (a provider-label map, plus a Settings intent that requires one handoff per supported provider and enforces that invariant over the provider list rather than a fixed pair).

## Payload shape invariants

The verifier enforces these for every provider's plugin bundle:

- exposes a `first-tree` manual-activation skill
- `first-tree-read` and `first-tree-write` remain single-file thin loader stubs
- must not expose `first-tree-seed`

Payload integrity is a hard contract: every provider projection must satisfy the release digest checks. A provider projection may not grow its own product or authority rules.

## Consent and trust

Provider-native consent and trust stay provider-owned. A driver never grants, bypasses, or emulates provider trust. When a provider exposes no trust surface, the driver reports that fact instead of inventing a consent flow.

## Providers without a session-start hook

Such a provider cannot receive automatic activation. Its enable plan must return explicit manual-activation next actions rather than failing.

## What "managed" gives you

A managed runtime provider (see the `opencode` provider work in #2077) supplies managed skills, MCP/config projection, and a runtime handler. That content is a useful **reference** for a BYO plugin payload, but it is not the BYO plugin install lifecycle — the BYO driver still has to implement probe, hook inspection, marketplace validation, install, and uninstall against the provider's own plugin system.

## Detection pitfall

`pi` sets `CLAUDECODE=1` itself. Any agent-type detection keyed on that marker will misclassify it as Claude Code. Its own markers are `OMPCODE=1` and `PI_SESSION_FILE` / `PI_SESSION_ID`.


## Two-branch provider logic (silent-bug class)

Beyond the four enumerated sites, several places branch as "claude-code vs everything else" or "codex vs claude-code". A third provider silently lands in the wrong branch — no error, wrong behavior:

- `adapter-observation.ts` provider display label: `provider === "codex" ? "Codex" : "Claude Code"`. Derive labels from a provider→label map, never a two-way conditional.
- `client-preflight.ts` project-root resolution: `env.CLAUDE_PROJECT_DIR` for claude-code, cwd best-effort labeled `codex_cwd_best_effort` for everything else. A new provider needs its own honest resolution path and label.
- `commands/context/enable.ts`: `hookRequired = provider === "codex"`. Hook requirements must be a per-provider fact, not a default-by-omission.
- `packages/shared/src/config/server-config.ts`: a refine permits only codex/claude-code for a server-config provider field.
- `commands/logout.ts` and `core/client-switch.ts`: per-provider cleanup loops enumerate the two-provider list.
- `scripts/build-context-integration-bundle.mjs`: the minimumVersion ternary maps everything non-claude to the codex value; skill text branches on claude vs codex.

Rule: when adding a BYO provider, sweep for `provider === "claude-code"` and `provider === "codex"` in BYO-context code and decide each site explicitly — give the new provider its own branch or record why the default is correct. Two-branch conditionals over the BYO provider set are a bug, not a style issue.

Sites using other vocabularies (managed runtime, auth, daemon start) are out of scope for this sweep.

## Release qualification boundary

`docs/context-integration.md` § Qualification status records that no real-provider surface evidence exists for any BYO scenario, and that the three-check release bar (tracked in #2239, defined in #2242) requires real Claude Code, Codex, and OpenCode evidence; unit tests and mock QA do not substitute. Consequences:

- an implementation PR must not claim its provider is release-qualified or GA;
- it must not imply it discharges the existing claude-code/codex bar;
- provider wording in that doc must stay truthful; real-provider evidence work belongs to #2239 / #2236.


## OpenCode plugin mechanics (verified from official docs, 2026-12)

Findings from the opencode slice research (to be re-verified against the shipped PR):

- Local plugin directories are registered in the **global opencode.json `plugin` array** (singular — OpenCode 1.18.7 reads `config.plugin`, see `packages/opencode/src/config/config.ts` `resolveLoadedPlugins`; a `plugins` array is never loaded); `opencode plugin add` cannot install local paths, so the BYO driver registers the path itself.
- The config merge is **additive and reversible**: the driver reads the existing `opencode.json`, keeps every key it did not author, writes the singular `plugin` array, and refuses to write at all when the existing file does not parse — an unparseable config is left byte-identical.
- Uninstall removes **exactly what the install recorded** in `<configDir>/.first-tree/context-plugin-install.json` (the plugin spec entry, the skill files it wrote, and the pre-install content of those files). It never matches by substring and never deletes a skill directory recursively, so unrelated plugins and user files under a skill directory survive.
- Auto-discovery of `.opencode/plugins` covers only direct files / immediate package dirs.
- **Skills are discovered only from `.opencode/skills` and `~/.config/opencode/skills` — never from inside plugin directories.** A plugin bundle alone does not surface skills to an OpenCode session; the install path must project the thin-loader skills into a location OpenCode actually discovers, or activation cannot satisfy "the session can read Team Context".
- No declarative hooks.json surface exists (programmatic `session.*` hooks only) → **opencode takes the manual-activation path**; do not claim a hook surface for it in the payload or enable plan.

Generalizing for the next slices: before writing any driver, verify the provider's three discovery surfaces independently — plugin registration, skill discovery, hook surface — and let the hook-surface answer decide manual-activation vs hook-driven, never assume it by symmetry with an existing provider.
