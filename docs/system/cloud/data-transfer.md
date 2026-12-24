---
title: "Data Transfer And Shutdown Notice"
description: "Member data export and import between deployments, and the deployment shutdown notice."
soft_links:
  - /system/cloud/web-console.md
  - /system/cloud/chat/NODE.md
  - /system/cloud/agents/NODE.md
  - /system/cloud/release/hosted-service.md
---

# Data Transfer And Shutdown Notice

Members can move their own history from one First Tree deployment to another. A
deployment that is going to stop can tell its users before it stops.

---

## Decision

**Export is member-scoped, not Team-scoped.** One export contains the data that
the member can already read in one Team. This includes the Team documents and
skills, which each member can read. The Team role has no effect, so an admin
cannot use export to read the chats of other members.

**An import file is untrusted input.** The Server never uses an id, an identity,
or an authority marker from the file directly.

## File Contents

The file is NDJSON with one record per line. The records are a header, agents,
chats with their messages, documents with their versions and comments, skills,
attachments, and an end record. A file without an end
record is incomplete. The record schemas are in
`packages/shared/src/schemas/data-transfer.ts`.

| Included | Not included |
| --- | --- |
| Chats where the member speaks or watches, with messages | Chats that the member deleted |
| Attachments that still have bytes | Expired attachments |
| Agents that the member manages: name, instructions, provider, model | Env values, MCP servers, and all credentials |
| Display names of other participants | Accounts and profile data of other participants |
| Team documents with all versions and comments, when the source Server has documents on | Scheduled jobs and Context Tree bindings |
| Team skills that are not retired, as complete ZIP bundles | Team repositories and shared prompts, and the skill selection of each agent |

## Import Contract

- **Ids are derived again.** Each new id is a hash of the importing member and
  the source id. A file cannot address existing rows, and a repeated import
  skips the rows that it created before.
- **Identities do not transfer.** The exporting member becomes the importing
  member. Each other participant becomes a deleted-status placeholder that only
  gives old messages a name.
- **History is inert.** The import does not use message dispatch. It wakes no
  agent and sends no notification. Server-owned metadata is removed.
- **Imported agents are private and have no computer.** The member connects a
  computer before an agent can work again.
- **Limits apply.** The Team agent limit and attachment quota stay in force. An
  attachment that exceeds a quota is counted as failed and does not stop the
  import.
- **Batches commit separately.** An interrupted import keeps its completed
  batches. The member repeats the import to add the remaining rows.

Two members who import the same shared chat each get a separate copy. Team
documents and skills are different, because the whole Team shares them:

- **The existing item stays.** An import skips a document whose slug, or a skill
  whose name, is already in the target Team. When teammates import the same
  source Team, the first import adds the items.
- **A repeated import adds new document versions.** This applies only to a
  document from an earlier import by the same member. If someone published a
  different version in the target Team, the import stops at that version.
- **Imported authors are marked.** An author other than the importing member gets
  the suffix `(imported)`, because the Server cannot verify the name.
- **Permissions stay the same.** Any member can add documents. Only a Team admin
  can add skills; for other members the import counts them as forbidden.
- **Documents need the feature.** If `FIRST_TREE_DOCS_ENABLED` is off, the import
  counts the documents as disabled. The member can turn it on and import again.

## Shutdown Notice

`FIRST_TREE_SUNSET_AT` sets the shutdown time. The public bootstrap config
publishes it, and the Web app then shows a notice on the landing page and in the
desktop and mobile shells. The notice links to `/announcements/shutdown`.

The time is deployment configuration and not a constant in the Web build,
because self-hosted deployments run the same build and must not show the notice.
The setting only controls the notice. It does not stop the service.
