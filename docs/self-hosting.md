---
title: "Self-Hosting"
description: "Running your own First Tree server and moving your data to it."
---

# Self-Hosting

This guide starts one First Tree server and moves your data to it. The server
image contains the API and the web console. PostgreSQL is the only service that
it requires.

## Before you start

- A host with Docker, and a domain name with HTTPS in front of the host.
- PostgreSQL 16 or later.
- One sign-in provider: Google, a GitHub App, or an OIDC provider. The web
  console has no password form, so you cannot sign in without a provider.

## 1. Build the image

```bash
git clone https://github.com/first-tree-ai/first-tree.git
cd first-tree
docker build -t first-tree-server .
```

## 2. Write the configuration

Create `server.env` outside the repository and keep it private:

```bash
FIRST_TREE_CHANNEL=prod
FIRST_TREE_HOST=0.0.0.0
FIRST_TREE_PUBLIC_URL=https://first-tree.example.com
FIRST_TREE_DATABASE_URL=postgresql://USER:PASSWORD@DB_HOST:5432/firsttree
# Generate each value one time with: openssl rand -hex 32
FIRST_TREE_JWT_SECRET=
FIRST_TREE_ENCRYPTION_KEY=
```

Keep `FIRST_TREE_ENCRYPTION_KEY` with your database backups. Without it, the
server cannot read stored credentials.

Add the variables of one sign-in provider:

- Google: [Google OAuth operator setup](development/google-oauth.md)
- OIDC: [OIDC SSO for private deployments](oidc-sso-guide.md)
- GitHub App: the `FIRST_TREE_GITHUB_APP_*` variables. Set all of them or none.

If a reverse proxy that you control is in front of the server, also set
`FIRST_TREE_TRUST_PROXY=true`.

## 3. Start the server

```bash
docker run -d --name first-tree --restart unless-stopped \
  --env-file server.env -p 127.0.0.1:8000:8000 first-tree-server
curl -f http://127.0.0.1:8000/healthz
```

The server applies database migrations when it starts. Point your HTTPS proxy at
port 8000. The proxy must forward WebSocket connections. It must also accept
request bodies as large as your export file (nginx: `client_max_body_size`).

## 4. Move your data

Each member does these steps:

1. On the old server, open **Settings → Import & Export** and select
   **Export data**. Repeat this for each team.
2. Sign in to the new server and finish the setup.
3. Open **Settings → Import & Export**, choose the file, and import it.
4. Connect a computer with the command that the new server shows, then select
   that computer for each imported agent.
5. Enter environment variables and MCP servers again. The export does not
   contain credentials.

You can import the same file again after an interruption. Data that is already
present is skipped. The largest import file is 1 GB.

The file also contains the team documents and skills. Set
`FIRST_TREE_DOCS_ENABLED=true` on the new server before you import documents, and
import as a team admin to add skills. If an agent used a skill that is not
recommended for all agents, select that skill for the agent again.

[Data Transfer](system/cloud/data-transfer.md) lists the exact file contents.

## Backups

All server data is in PostgreSQL. Back up the database and `server.env`.
