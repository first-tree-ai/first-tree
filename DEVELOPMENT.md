# Local Development

This is the contributor entrypoint for running First Tree from a source
checkout. For architecture, ownership, and package-level conventions, keep
using [AGENTS.md](AGENTS.md). For the PR workflow, see
[CONTRIBUTING.md](CONTRIBUTING.md).

## Prerequisites

- Node.js 22.13 or newer. Node.js 24 is recommended.
- pnpm 10.x.
- Docker, for the local PostgreSQL service in [docker-compose.yml](docker-compose.yml).
- Optional: an HTTPS tunnel tool such as `ngrok`, `cloudflared`, or a similar
  service when testing real GitHub App callbacks and webhooks.

## Quickstart

From the repository root:

```bash
pnpm install
cp .env.example .env   # then CHOOSE a POSTGRES_PASSWORD and put the same value in FIRST_TREE_DATABASE_URL
docker compose up -d   # PostgreSQL binds to 127.0.0.1 on the host
DATABASE_URL="$(grep -m1 '^FIRST_TREE_DATABASE_URL=' .env | cut -d= -f2-)" pnpm --filter @first-tree/server db:migrate
pnpm --filter @first-tree/server dev
pnpm --filter @first-tree/web dev --host 127.0.0.1
```

`POSTGRES_PASSWORD` has no default: `docker compose up -d` fails until you
replace the empty value in `.env` with a password you chose. Compose reads
`.env` for its own interpolation only and does not export those values to
your shell, so the migration command above takes the configured URL straight
from `.env` instead of interpolating `$POSTGRES_PASSWORD` (a fresh shell has
no such variable). In `.env`, write the chosen password directly into
`FIRST_TREE_DATABASE_URL` — dotenv does not expand `${...}` references.

### Exposing PostgreSQL beyond localhost (explicit opt-in)

`POSTGRES_USER` and `POSTGRES_PASSWORD` are applied by the Postgres image
**only when it initializes an empty data directory**. The named `pgdata`
volume is reused across restarts, so changing those values and restarting
Compose does NOT change the credentials the running database accepts — it
can silently publish the existing database while the old role and password
remain active. Follow the path that matches your volume state, and never
change the bind host before you have verified the effective credentials.

#### Path A: fresh pgdata volume (first initialization)

Choose your own password first — generate one, put it in `.env`, and only
then start Compose:

```bash
openssl rand -hex 16   # copy the output into both places below
```

```dotenv
POSTGRES_HOST=0.0.0.0
POSTGRES_USER=firsttree_remote
# Fill this in with the value you generated above. Left empty on purpose:
# Compose refuses to start while it is empty, so a copy-paste cannot ship a
# shared default.
POSTGRES_PASSWORD=
# ...and the same password in the connection URL:
# FIRST_TREE_DATABASE_URL=postgresql://firsttree_remote:<same-password>@localhost:5432/firsttree
```

The empty `POSTGRES_PASSWORD=` is the enforcement point: `docker compose up -d`
fails until you replace it, so the "choose your own password" step cannot be
skipped by copying this example. This path is only correct when the `pgdata`
volume is new — if it already holds a database, use Path B.

#### Path B: existing pgdata volume

The volume already holds a database initialized with its original
`POSTGRES_USER`/`POSTGRES_PASSWORD`. Verify those effective credentials
BEFORE changing the bind host — if you cannot, do not expose it:

```bash
# 1. Verify the credentials the running database actually accepts
#    (against the loopback binding that is already active):
psql "postgresql://<user>:<password>@127.0.0.1:5432/firsttree" -c "select 1"
# 2. Only if step 1 succeeds with a NON-DEFAULT credential, write the SAME
#    verified values into .env — overriding POSTGRES_USER/PASSWORD here
#    changes nothing inside the existing volume — then set
#    POSTGRES_HOST=0.0.0.0 and restart Compose.
```

Successful authentication alone is not enough: volumes initialized with the
previous Compose default or a documented placeholder also authenticate
fine, and those are exactly the credentials an attacker will try first.
Treat any of these as UNVERIFIED for the purposes of external binding — the
user `firsttree`, and any password you did not personally generate for this
database (including values copied from docs, examples, or a teammate's
`.env`):

- If the verified credential is a default or placeholder, **rotate it
  first** (create/alter a dedicated role with a generated password and
  re-verify), and keep the volume on its loopback binding until the rotation
  is done and re-verified. Do not enable `POSTGRES_HOST=0.0.0.0` in between.
  Creating the new role is not the rotation: the old credential stays valid
  until you drop it or change its password, so the gate is not "the new role
  logs in" but "the old credential is rejected".
- Before changing the bind host, verify the old default/placeholder
  credential is DEAD — log in with it and expect the server to reject the
  attempt (e.g. after the rotation, `psql "postgresql://firsttree:<old
  password>@127.0.0.1:5432/firsttree" -c "select 1"` must fail
  authentication). External binding is allowed only once the new non-default
  credential authenticates AND the old credential is refused.
- Only after a non-default credential authenticates in step 1 may the bind
  host change.

Any mismatch between the verified credentials and what you write into
`FIRST_TREE_DATABASE_URL` is a mistake to fix before exposing, not after.
Neither path touches the data in the `pgdata` volume; if you instead want
new credentials for an existing volume, that is a migration (create roles,
re-init into a new volume) — out of scope here.

Only do this on a trusted network; the container also listens on the Compose
network regardless of `POSTGRES_HOST`, so sibling containers are unaffected.

Run the server and web commands in separate terminals. The server command
loads the root `.env` file and enables the local dev GitHub callback stub via
its package script.

## Local URLs

- API server: `http://127.0.0.1:8000`
- Web workspace: `http://127.0.0.1:5173`
- Liveness check: `http://127.0.0.1:8000/healthz`
- Structured health check: `http://127.0.0.1:8000/api/v1/health`

Useful smoke checks:

```bash
curl http://127.0.0.1:8000/healthz
curl http://127.0.0.1:8000/api/v1/health
```

## Minimal `.env`

For basic server and web development, these values are enough:

```dotenv
FIRST_TREE_DATABASE_URL=postgresql://firsttree:<your-password>@localhost:5432/firsttree
FIRST_TREE_HOST=127.0.0.1
FIRST_TREE_PORT=8000
FIRST_TREE_CHANNEL=dev
```

The local `dev` channel can auto-generate `FIRST_TREE_JWT_SECRET` and
`FIRST_TREE_ENCRYPTION_KEY` when they are omitted. Set stable values only when
you need tokens or encrypted local rows to survive config regeneration.
`FIRST_TREE_JWT_SECRET` is used verbatim as the HS256 signing key (its UTF-8
bytes). To boot, it must be a well-formed encoding of at least 32 random
bytes — canonical unpadded base64url (43+ chars) or hex (64+ chars, upper or
lower case); `openssl rand -hex 32` is the easiest way to generate one.
Weak/default, well-known passphrase, low-entropy, too-short, or invalidly
encoded values fail boot. Rotation is two-phase: first set
`FIRST_TREE_JWT_PREVIOUS_SECRET` to the new secret while
`FIRST_TREE_JWT_SECRET` stays on the old value and roll the replicas, then
swap them so signing uses the new secret and the old one stays available for
verification until its tokens expire (the two must differ; same rules; see
[docs/cli-reference.md](docs/cli-reference.md)). Deployments whose current key
the boot guard rejects must first switch to a compliant
`FIRST_TREE_JWT_SECRET` — the old value cannot be placed in the previous slot.

The Vite web dev server proxies `/api/v1` to
`http://localhost:8000` by default. If your server is on another port or host,
start web with:

```bash
VITE_PROXY_TARGET=http://127.0.0.1:8001 pnpm --filter @first-tree/web dev --host 127.0.0.1
```

## GitHub Integration

A real GitHub App is not required for ordinary UI, API, CLI, or database work.
The local server's `dev` script enables `/api/v1/auth/github/dev-callback`,
which the login page can use to create a local test identity without a
github.com round trip.

Use [docs/development/local-github-app.md](docs/development/local-github-app.md)
when you need to test real GitHub OAuth, App installation, webhook ingestion,
installation-token flows, the repository picker, or one-click Context Tree
initialization.

## Local CLI Isolation

If you are developing the CLI or client runtime and need an in-tree
`first-tree-dev` command next to production or staging installs, use
[docs/development/local-dev-isolation.md](docs/development/local-dev-isolation.md).
That flow installs the dev binary and service into separate names and homes so
it does not touch `first-tree` or `first-tree-staging` state.

## Troubleshooting

### Stale `@first-tree/shared` Dist Builds

Some package exports resolve to `packages/shared/dist` when a built package is
loaded outside the TypeScript dev path. If a CLI, server, or test run appears
to use old shared schemas or channel config, rebuild shared:

```bash
pnpm --filter @first-tree/shared build
```

For broad changes, a full build is the simplest reset:

```bash
pnpm build
```

### Migration Env Var Naming

The running server reads `FIRST_TREE_DATABASE_URL`. Drizzle's CLI config reads
`DATABASE_URL`, so migration commands must pass `DATABASE_URL` explicitly,
reading the configured URL out of `.env`:

```bash
DATABASE_URL="$(grep -m1 '^FIRST_TREE_DATABASE_URL=' .env | cut -d= -f2-)" pnpm --filter @first-tree/server db:migrate
```

Use the same pattern for `db:generate`, `db:migrate`, and `db:studio`. This
works in a fresh shell: Compose reads `.env` for its own interpolation and
never exports it to the invoking shell, so `$POSTGRES_PASSWORD` would expand
to an empty string there.

### Port Conflicts

The server defaults to port `8000`. Override it in `.env`:

```dotenv
FIRST_TREE_PORT=8001
```

Then point Vite at the new API target:

```bash
VITE_PROXY_TARGET=http://127.0.0.1:8001 pnpm --filter @first-tree/web dev --host 127.0.0.1
```

The web dev server defaults to port `5173`. If that port is busy, Vite prints
the alternate URL it selected. Use that URL in the browser.
