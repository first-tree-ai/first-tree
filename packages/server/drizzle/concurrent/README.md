# Concurrent index migrations

This directory is the operator-run, non-transactional lane for large-table
index migrations. It is **never** executed by server boot or by Drizzle's
transactional migrator. Running large builds here also keeps them out of the
server's 20-second boot migration stage.

Use this lane when a migration needs `CREATE INDEX CONCURRENTLY` (or another
statement PostgreSQL cannot execute inside a transaction) on a large table.
Keep the matching regular Drizzle migration in `packages/server/drizzle/` with
the same index definition and `IF NOT EXISTS`; run this lane **before**
deploying that migration / restarting the server. Do not modify existing
Drizzle migration files, `meta/_journal.json`, or `LATEST`.

## File format

- Filename: `NNNN_description.sql` (executed in filename order). Only top-level
  `*.sql` files in this directory are read.
- Statements: separate every statement with the Drizzle convention
  `--> statement-breakpoint` so each runs as its own autocommit statement.
  Comments and empty statements are ignored.
- Rollback: a standalone `-- rollback` line starts the optional rollback
  section. `apply` runs only the forward section; `rollback 0001_example.sql` runs only
  the rollback section.
- Index names: use top-level `CREATE [UNIQUE] INDEX [CONCURRENTLY] [IF NOT EXISTS] name ON schema.table ...`
  statements with explicit index names and `IF NOT EXISTS` so a rerun after a
  partial failure resumes cleanly. **The table must be schema-qualified**
  (`public.example_table`, `"my schema"."example table"`); the runner rejects an
  unqualified table name before it runs any statement or cleanup, because it
  does not reproduce the session `search_path` resolution PostgreSQL applies to
  the create statement. The runner validates every parsed `CREATE INDEX` target;
  DO-block/dynamic SQL is not detected.

Example (template only):

```sql
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_example"
  ON public."example_table" ("column");
--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS public."idx_example_old";

-- rollback
DROP INDEX CONCURRENTLY IF EXISTS public."idx_example";
```

## Locking, ledger, and validity checks

- The runner opens one `postgres-js` session with `max: 1` and executes all
  statements outside any transaction.
- It acquires the session advisory lock `pg_try_advisory_lock(hashtext('drizzle_migrations'))`
  (the same key used by the server boot migration preflight), polling until
  the timeout (default 15s). It holds the lock for the whole run and releases
  it in `finally`. On timeout it fails with a lock-contention error; wait for
  the other operator or server boot to finish and rerun.
- Applied files are recorded in
  `drizzle.__concurrent_index_migrations (name text primary key, applied_at timestamptz not null default now())`
  (created if missing). A file is recorded only after all forward statements
  and validity checks pass; recorded files are skipped on later runs. A
  failure leaves the file unrecorded, so a rerun resumes from the start of
  that file.
- Before each `CREATE INDEX`, the runner inspects `pg_index` and, if an index
  with the same name on the statement's `ON schema.table` already exists but
  is invalid (`indisvalid` or `indisready` is false), drops that table's index
  with `DROP INDEX CONCURRENTLY IF EXISTS` so the create actually runs. The
  table is resolved through `pg_index.indrelid`; a same-named index on another
  table is never treated as the target.
- Index and table names share one per-schema namespace, so **before any forward
  or cleanup DDL**, the runner checks that each target index name is free in its
  schema (any relation kind counts, not just indexes). If another relation —
  typically an index on a different table — already holds that name,
  `CREATE INDEX IF NOT EXISTS` would silently no-op while the rest of the file
  (including a replacement `DROP`) still ran, so the run fails closed naming the
  index, schema, and occupant. Known trade-off: a file that first DROPs a
  same-named index on another table in the same schema and then creates it here
  is rejected too; that shape is pathological and failing closed is acceptable.
- `CREATE INDEX IF NOT EXISTS` silently skips an existing index without
  comparing its definition, so a **valid** same-named index on the target table
  is a second false-success path. **Before running any forward DDL in the file**
  (including an explicit replacement `DROP`), the runner asks PostgreSQL to
  render the migration's expected definition (on an empty `LIKE` temp table)
  and compares it with `pg_get_indexdef` of the existing index: different keys,
  uniqueness, method, predicate, or options fail closed with the index name,
  table, and file name, and the file stays unrecorded. The mismatch is detected
  before any old index is dropped, so a failed replacement cannot leave the
  target without its prior index. Only indexes that were already valid before
  the file ran are compared; an index this run (re)created is validated by the
  checks below instead.
- After the file runs, every parsed index must exist with `indisvalid = true`
  and `indisready = true`. An invalid or missing index is retried once; if it
  is still invalid, the run fails with the index name and file name and leaves
  the file unrecorded.
- The advisory lock only covers the moment the server boot preflight checks
  it; the server releases it before Drizzle starts, while this lane holds it
  for its whole run. A lane that starts after the preflight check can still
  overlap the Drizzle migrator even though both use the same key. Do not run
  the lane while a server boot/restart is in progress or could start
  concurrently: wait until the Drizzle migrator has finished (or stop the
  server first), then run the lane.

## Operator procedure

1. Add the forward `CREATE INDEX CONCURRENTLY IF NOT EXISTS ...` statement (and
   optional `-- rollback` section) as a new file in this directory, together
   with the matching transactional Drizzle migration using `IF NOT EXISTS`.
2. Run the lane only when no server boot/restart is in progress or can start
   concurrently. The boot preflight releases its advisory lock before Drizzle
   runs, so the shared lock does not keep the lane and the Drizzle migrator
   from overlapping. Wait for the Drizzle migrator to finish (or stop the
   server), then run the lane before booting the new server version.
   - Local checkout:
     ```bash
     DATABASE_URL="$(grep -m1 '^FIRST_TREE_DATABASE_URL=' .env | cut -d= -f2-)" \
       pnpm --filter @first-tree/server db:concurrent-indexes
     ```
     Or pass the URL explicitly:
     ```bash
     DATABASE_URL="postgresql://firsttree:replace-this-password@localhost:5432/firsttree" \
       pnpm --filter @first-tree/server db:concurrent-indexes apply
     ```
   - Containerized operator job: the runtime image has only production
     dependencies and does not include `tsx`, so use a build stage image (or
     any repo checkout/CI job with dev dependencies and network access to the
     database):
     ```bash
     docker build --target build -t first-tree-server-tools .
     docker run --rm --network host \
       -e DATABASE_URL="postgresql://firsttree:replace-this-password@host:5432/firsttree" \
       first-tree-server-tools pnpm --filter @first-tree/server db:concurrent-indexes
     ```
3. Confirm the command prints the applied files and exits 0, then deploy the
   matching migration / restart the server. Server boot still runs the
   transactional Drizzle migrations; the `IF NOT EXISTS` statement skips the
   now-valid index.

## Recovering from an invalid index

An interrupted or cancelled `CREATE INDEX CONCURRENTLY` can leave an invalid
index behind. Rerun `apply` after the server has finished migrating (or is
stopped); the runner drops any invalid index on the target table matching a
`CREATE INDEX` target and recreates it. If the runner still reports the index
as invalid after its bounded retry, inspect it manually:

```sql
SELECT c.relname, i.indisvalid, i.indisready
FROM pg_index i
JOIN pg_class c ON c.oid = i.indexrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relname = 'idx_example';
```

The temporary probe table is created as `pg_temp.<generated name>`; the runner
only drops a probe table after that exact `CREATE TEMP TABLE` succeeded, and
always addresses cleanup as `pg_temp.<generated name>`, never through
`search_path`.

Then drop it outside a transaction (`DROP INDEX CONCURRENTLY IF EXISTS public."idx_example";`)
and rerun `apply`. Because the failed file was not recorded in the ledger, the
rerun starts from that file.

## Rollback

```bash
DATABASE_URL="postgresql://firsttree:replace-this-password@localhost:5432/firsttree" \
  pnpm --filter @first-tree/server db:concurrent-indexes rollback 0001_example.sql
```

`rollback` acquires the same advisory lock, runs the file's rollback
statements outside a transaction, and deletes the ledger row only after every
statement succeeds. It fails clearly for an unknown file, a file without a
`-- rollback` section, or a file that is not applied. If a rollback statement
fails, the ledger row is kept so the rollback can be retried. Rollback drops
the concurrent index; if the matching Drizzle migration has already been
applied, it will not recreate the index automatically.
