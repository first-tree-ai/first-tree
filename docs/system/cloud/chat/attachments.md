---
title: "Attachments"
description: "Generic PostgreSQL-backed attachment/blob primitive and how chat messages reference uploaded binary payloads."
decisionLocksCode: true
soft_links:
  - /system/cloud/chat/messaging.md
  - /system/cloud/agents/resources.md
  - /system/cloud/team/tenancy-and-identity.md
---

# Attachments

## Decision

Attachments are a generic Cloud blob primitive. They store immutable binary
bytes and metadata once, then business surfaces such as chat messages carry the
attachment id to authorized readers. The primitive itself is not chat-specific.

Binary payloads and their metadata belong together in PostgreSQL. Attachments
reuse the Cloud's existing persistence backend instead of introducing a
separate object-storage service.

## Storage And Access

An attachment row carries the immutable payload bytes together with identity,
owning organization, uploader, filename, declared MIME and measured size,
timestamps, and lifecycle state. The uploader is a stable organization-scoped
actor: ordinarily the managing-human identity that authorizes a human or agent
upload, or a trusted Integration service identity when an external channel
ingests the bytes. PostgreSQL is the system of record for both the blob and
every reference to it.

This keeps the Cloud on one persistence, backup, and deployment boundary.
Attachment growth is explicitly bounded rather than delegated to another
service: the per-file limit and organization object/byte quotas constrain the
impact on PostgreSQL, its WAL, replicas, and backups. The per-file and byte
limits remain fixed, while the object-count ceiling has a governed default and
may be tuned per deployment. This lets installations dominated by small
attachments raise the row-count allowance without removing the byte backstop.

Upload is organization-scoped so the uploader resolves to a stable actor owned
by that organization, and the route accepts an octet-stream body with MIME and
filename metadata supplied out of band. A trusted Integration uploader is not
an Agent lifecycle entity and is accepted only through its server-owned ingress
path; ordinary upload APIs cannot claim Integration identity. Storage is
quota-governed with hard rejection: an over-limit upload fails with a
machine-readable error, and there is no soft-warn mode. Current limits are 10
MiB per file, 2 GiB total bytes per organization, and 10,000 objects per
organization by default. Deployments may change the object-count ceiling while
the per-file and byte limits remain fixed. Per-caller concurrency uses the same
stable actor identifier, so separate external Bot bindings do not share an
accidental global caller bucket.

Download uses an authenticated capability model: a valid user session plus the
unguessable attachment id is enough to fetch the bytes. There is no independent
attachment-to-chat ACL in the primitive, because the primitive does not own a
business binding. Upload concurrency is bounded per caller, and each buffered
upload is capped by the fixed per-file limit. Downloads return the immutable
PostgreSQL payload through the authenticated Server path; there is no presigned
external-storage URL.

## Chat Usage

Ordinary chat image sends upload bytes first, then send one `format: "file"`
message whose content references the uploaded image attachment ids and
user-facing metadata. Message visibility and routing decide who learns those
ids; the blob layer does not re-check chat membership. Image bytes may enter
from a human composer upload, an agent's `chat send` that captures an explicit
markdown image inside the sender's workspace, or a trusted external-channel
Integration ingesting a message that is admitted into canonical chat history.
In the agent case the sending host captures the embed at send time under the
same provenance fence as document capture. In the Integration case, the
server-owned ingress downloads bytes using the external Bot binding and records
a stable Integration uploader identifier scoped to that Bot binding.
The external human remains the message's external author, while the Integration
is only the binary importer and the Bot-bound Agent remains the work recipient.
Only storage and rendering converge — sender identity, external authorship and
message provenance stay distinct.

A tracked request keeps its decision-self-sufficient question as textual
`request` content. Images accompanying that question are generic attachment
references in the same message's metadata, tagged as images and rendered with
the question. The attachment therefore remains orthogonal to the request
lifecycle rather than creating a second request-body shape.

Agent image capture is best-effort and never fails the send. An embed is
captured only when it is an explicit markdown image inside the sender's
workspace and not inside a code block that the rendered markdown treats as code
(a fenced block at any container depth — including inside a blockquote or list
item — or an indented code block). Image syntax inside an inline code span
stays eligible for capture: fenced/indented blocks are the unambiguous boundary
for a shown sample, whereas honoring inline code would require the send-side to
reproduce the renderer's full inline CommonMark parsing, creating renderer-parity
risk; a full image embed written inside inline code is rare and treated as live.
When one embed cannot be captured (too large, unreadable, or beyond the
per-message cap) while another in the same message succeeds, the uncapturable
embed is dropped from the caption rather than left as a workspace path that would
render broken. So a successful send does not guarantee every eligible embed
became an attachment.

For group image sends, the same explicit addressing rules from
[messaging.md](messaging.md) apply. Uploading bytes does not itself wake anyone;
only the chat message that carries the image references participates in
fan-out.

Messages also reference attachments through a generic message-attachment
reference carried in message metadata (one reference per attachment, tagged by
kind: image, document, or file). The reference holds the attachment id, display
metadata, and optionally a client-computed content hash; the bytes never travel
in the message body. Document preview was the first consumer of this generic
reference: when an agent reply or a `chat send` names a workspace `.md`, the
sending host uploads the file's bytes at send time and rewrites the mention into
a link to the reference; the reader lazy-fetches the bytes by id and verifies
hashes when present. Tracked-request images use the same generic carrying layer.
Ordinary and historical image messages retain the older `format: "file"`
content shape.

The Web composer also uses the generic metadata reference for human-uploaded
non-image files. A user may attach a text, document, or office file while
starting a chat, answering an open request, or sending in an existing chat. The
upload still goes through the same organization-scoped attachment primitive and
fixed size cap; the message carries only the reference. Ordinary text messages
may have an empty body when they carry at least one valid metadata attachment
reference, so an attachment-only human send is a real message. `request`
messages still require a decision-self-sufficient text body.

Agent runtimes consume non-image metadata references by fetching the referenced
bytes into local files and adding those file paths to the model-facing inbound
message. This keeps Cloud storage generic while letting Claude/Codex handlers
open uploaded documents with their normal file-reading or shell tooling.

External-channel ingestion only captures resources from messages that the
trusted adapter has admitted into canonical history and explicitly addressed to
an Agent. It does not mirror unaddressed room traffic. The adapter preserves the
external resource reference and reports a typed unavailable result when a
resource is deleted, restricted, unsupported, over the Cloud size/reference
limit, or otherwise cannot be stored; one failed resource does not discard the
message or its successfully captured siblings.

Message-carried attachment bytes have a bounded server-side lifetime. An actual
message reference classifies a ready attachment as a conversation payload;
references may come from Web chat and requests, new-chat composition, Agent
send and receive paths, or trusted external-channel ingestion. Those payloads
become eligible for deletion after 14 days even while their immutable messages
retain the references. A generic attachment with no message reference stays
outside this age-based policy and remains governed by the shared release and
orphan lifecycle. Cleanup runs on a daily cadence and frees both the PostgreSQL
payload and the Team's attachment quota. Readers must preserve the message and
explain that an unavailable payload may have expired instead of treating the
message itself as corrupt.

## Constraints

- Consumers own authorization above the capability primitive. If a future
  surface needs revocation or attachment-scoped ACLs, that surface must add a
  real binding instead of relying on a loose `chatId` check.
- Blobs are immutable after upload and can be cached by id/ETag.
- Documents, arbitrary files, and tracked-request images use the generic
  message-attachment reference. Ordinary and historical image messages remain
  on the older `format: "file"` content shape. This bounded convergence changes
  only the reference-carrying layer: images still render as inline thumbnails
  and documents as links, so kind-specific rendering persists. Retiring the
  legacy image shape remains a separate migration decision.
- Bytes are not content-addressed or deduplicated. A global content-hash dedup
  is deliberately avoided: an attachment's metadata (filename, uploader,
  timestamp) is bound one-to-one to its stored object, so collapsing identical
  bytes across organizations would leak the first uploader's metadata to
  another tenant. Duplicate blobs are accepted instead.
- Capture happens at send time on the sending host, because only the sender can
  read its own workspace files. The send side enforces a provenance fence — a
  sender may only reference files inside its own workspace — while read stays
  capability-based. Server validation and integrity differ by reference shape.
  A generic metadata attachment reference (document/file capture or a tracked
  request image) is validated by the server for blob existence and declared
  MIME/size; it MAY carry a client-computed hash — agent document capture
  supplies one, while human-composer and tracked-request image uploads may not —
  which a reader verifies only when the hash is present (and only where the
  client crypto primitive is available; the agent-runtime fetch path does not
  hash). The legacy image reference is validated only for its message payload
  shape (allowed MIME values), not against the stored blob, and is fetched by id
  with no digest verification. In neither case does the server recompute a hash
  or require the uploader to equal the message sender (the uploader is the
  managing-human identity, not the agent).
- Human composer uploads resolve their organization before the message write, so
  an initial message that creates a new chat can carry non-image metadata
  attachments.
- Trusted Integration uploads resolve the organization and Integration actor
  from a validated channel/Bot binding. The actor identifier is stable for that
  binding, participates in the existing per-caller upload concurrency boundary,
  and cannot be supplied by an untrusted caller. External authorship stays on
  the carrying message rather than being inferred from `uploadedBy`.
- PostgreSQL is authoritative for attachment payload bytes. New binary-content
  features reuse this attachment primitive instead of adding an external blob
  service or feature-specific payload storage.
- Lifecycle distinguishes conversation payloads from durable reusable bundles.
  An attachment that no consumer references within 24 hours of upload is an
  orphan, and removing its last reference may delete it immediately. A message
  reference preserves authored history but does not retain its binary payload
  beyond the 14-day server-side window. By contrast, any live Team Skill
  Resource or Agent Template bundle reference protects the attachment from
  age-based cleanup without a time limit. After the final such reference is
  released, a remaining message reference returns the payload to the 14-day
  conversation rule; without a message reference, shared release and orphan
  cleanup governs it. Every durable consumer must keep its references
  discoverable to the lifecycle sweep so a protected bundle can never be
  mistaken for an expiring conversation payload.
- The 14-day rule releases Cloud PostgreSQL storage and Team quota; it is not a
  privacy-erasure promise for copies already cached by a browser or downloaded
  to an Agent computer. Messages remain immutable after payload expiry, and
  clients degrade to an explicit expired-or-unavailable state.
