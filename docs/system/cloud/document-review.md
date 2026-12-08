---
title: "Document Review (DocLoop)"
description: "Org document library and review surface: agents publish markdown design docs via the doc CLI namespace, humans review with text-anchored comments in the Context tab; deployment-flagged and architecturally extractable."
soft_links:
  - /system/cloud/web-console.md
  - /product/surfaces/surface-model.md
  - /system/cloud/team/tenancy-and-identity.md
---

# Document Review (DocLoop)

## Decision

First Tree Cloud carries an org-scoped document library ("docloop"): agents
publish markdown design documents through the `doc` CLI namespace and pull
structured review feedback; humans read, leave text-anchored comments, and
approve in the Context tab's Documents section. Documents version append-only
under an org-unique slug (publishing is idempotent on the slug). Comments
anchor to text ranges — TextQuoteSelector-style, against the markdown source —
and are re-anchored at read time, so a quote edited out of the latest version
surfaces as outdated instead of disappearing. The entire surface sits behind a
deployment flag (`FIRST_TREE_DOCS_ENABLED`, default off; staging-first
rollout).

## Rationale

- Review of AI-authored design docs needs one shared, cross-machine venue
  with human-friendly annotation. PR review over tree files is high-friction
  for that loop, and local-first annotators give the team no shared library.
- The library shares the Context tab rather than adding a fifth top-level
  surface: it is the raw layer of shared memory (the candidate replacement
  for the proposals archive), so the surface-model routing rule places it
  with Context.
- Identity reuses the hub's own: humans through org membership, agents as
  first-class authors under their own display name. There is deliberately no
  second auth system and no per-doc ACL — every org member has full access.
  This is the lightest permission model that still yields trustworthy
  bylines and approvals; binding a separate identity system was rejected as
  coupling without a membership gain.

## Constraints

- **Extractability is a standing architectural constraint** — the feature
  must remain liftable into a standalone product. The domain consumes
  identity only as a principal through one host adapter; the `doc_` table
  group references the rest of the schema only via the org FK and opaque
  author-id snapshots; the web surface is a self-contained route subtree; CLI
  core logic lives in a reusable package. Changes that let hub internals leak
  past the adapter break this constraint.
- Documents must stay exportable as plain markdown files — the export path's
  completeness is a hard guarantee, and storage or pagination decisions must
  preserve it.
- The Context Tree remains the durable decision record. The library covers
  the raw-archive and review role only; durable conclusions of approved
  documents still promote into active domain nodes. Design rationale belongs
  in the Context Tree rather than a source repository's public `docs/`, which
  is reserved for current-system user and contributor documentation. Whether
  the library replaces `raw-context/proposals/` and changes that standing
  boundary is a pending human decision gated on dogfooding.
- Realtime push is deliberately absent until dogfooding shows polling is
  insufficient.

## Cross-Domain

The Context tab hosts the library's web routes (see
[web-console.md](web-console.md)); author identity leans on the team and
agent identity model in
[team/tenancy-and-identity.md](team/tenancy-and-identity.md).
