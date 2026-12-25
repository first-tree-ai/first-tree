import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  parseConcurrentIndexMigration,
  parseCreateIndexTarget,
  rollbackConcurrentIndexMigration,
  runConcurrentIndexMigrations,
} from "../db/concurrent-indexes.js";
import { sslOptions } from "../db/connection.js";

const TABLE = "concurrent_indexes_test";
const OTHER_TABLE = "concurrent_indexes_other_test";
const OTHER_SCHEMA = "concurrent_indexes_other_schema";
const VIEW_ONLY_TABLE = "columns";
const OFF_PATH_TABLE = "concurrent_indexes_off_path";

function requireDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL must be set by global setup");
  }
  return url;
}

function writeMigration(directory: string, name: string, lines: string[]): void {
  writeFileSync(join(directory, name), lines.join("\n"), "utf-8");
}

function quoteIdent(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

function postgresRecordingUnsafe(statements: string[], original: typeof postgres): typeof postgres {
  return ((url: string, options?: Parameters<typeof postgres>[1]) => {
    const client = original(url, options);
    return new Proxy(client, {
      get(target, property) {
        if (property !== "unsafe") return Reflect.get(target, property, target);
        return async (query: string, parameters?: never) => {
          statements.push(query.trim());
          return target.unsafe(query, parameters as never);
        };
      },
    });
  }) as typeof postgres;
}

describe("parseCreateIndexTarget", () => {
  it("parses targets separated by newlines and tabs", () => {
    expect(
      parseCreateIndexTarget(
        'CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_concurrent_parse"\n\tON public.concurrent_indexes_test ("a");',
      ),
    ).toEqual({
      name: "idx_concurrent_parse",
      table: { schema: "public", name: "concurrent_indexes_test" },
    });
  });

  it("keeps quoted table names containing ON intact", () => {
    expect(
      parseCreateIndexTarget(
        'CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_concurrent_parse" ON public."t on x" ("a");',
      ),
    ).toEqual({
      name: "idx_concurrent_parse",
      table: { schema: "public", name: "t on x" },
    });
  });
});

describe("parseConcurrentIndexMigration", () => {
  it("splits forward and rollback statements on breakpoints and ignores comments", () => {
    const parsed = parseConcurrentIndexMigration(
      "0001_example.sql",
      [
        "-- forward comment",
        'CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_one" ON "t" ("a");',
        "--> statement-breakpoint",
        "-- comment only",
        "--> statement-breakpoint",
        'CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "idx_two" ON "t" ("b");',
        "-- rollback",
        'DROP INDEX CONCURRENTLY IF EXISTS "idx_two";',
        "--> statement-breakpoint",
        ";",
        "--> statement-breakpoint",
        'DROP INDEX CONCURRENTLY IF EXISTS "idx_one";',
      ].join("\n"),
    );

    expect(parsed.name).toBe("0001_example.sql");
    expect(parsed.hasRollbackSection).toBe(true);
    expect(parsed.statements).toHaveLength(2);
    expect(parsed.statements[0]).toContain("CREATE INDEX CONCURRENTLY");
    expect(parsed.statements[1]).toContain("CREATE UNIQUE INDEX CONCURRENTLY");
    expect(parsed.rollbackStatements).toHaveLength(2);
    expect(parsed.rollbackStatements[0]).toContain('DROP INDEX CONCURRENTLY IF EXISTS "idx_two"');
    expect(parsed.rollbackStatements[1]).toContain('DROP INDEX CONCURRENTLY IF EXISTS "idx_one"');
  });

  it("reports when no rollback section exists", () => {
    const parsed = parseConcurrentIndexMigration(
      "0001_forward.sql",
      '-- comment\nCREATE INDEX CONCURRENTLY "idx" ON "t" ("a");',
    );

    expect(parsed.hasRollbackSection).toBe(false);
    expect(parsed.rollbackStatements).toEqual([]);
    expect(parsed.statements).toHaveLength(1);
  });
});

describe("concurrent index migration lane", () => {
  let admin: ReturnType<typeof postgres>;
  let directory: string;

  async function queryIndex(name: string): Promise<{ indisvalid: boolean; indisready: boolean } | undefined> {
    const rows = await admin.unsafe<Array<{ indisvalid: boolean; indisready: boolean }>>(
      `SELECT i.indisvalid, i.indisready
       FROM pg_index i
       JOIN pg_class c ON c.oid = i.indexrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relname = $1`,
      [name],
    );
    return rows[0];
  }

  async function queryIndexDefinition(name: string): Promise<string | undefined> {
    const rows = await admin.unsafe<Array<{ indexDef: string }>>(
      `SELECT pg_get_indexdef(c.oid) AS "indexDef"
       FROM pg_class c
       WHERE c.relname = $1`,
      [name],
    );
    return rows[0]?.indexDef;
  }

  async function queryIndexOnTable(
    name: string,
    schema: string,
    table: string,
  ): Promise<{ indisvalid: boolean; indisready: boolean } | undefined> {
    const rows = await admin.unsafe<Array<{ indisvalid: boolean; indisready: boolean }>>(
      `SELECT i.indisvalid, i.indisready
       FROM pg_index i
       JOIN pg_class ic ON ic.oid = i.indexrelid
       JOIN pg_namespace n ON n.oid = ic.relnamespace
       JOIN pg_class tc ON tc.oid = i.indrelid
       JOIN pg_namespace tn ON tn.oid = tc.relnamespace
       WHERE ic.relname = $1 AND n.nspname = $2 AND tc.relname = $3 AND tn.nspname = $4`,
      [name, schema, table, schema],
    );
    return rows[0];
  }

  beforeEach(async () => {
    const databaseUrl = requireDatabaseUrl();
    admin = postgres(databaseUrl, { max: 1, onnotice: () => {}, ...sslOptions(databaseUrl) });
    directory = mkdtempSync(join(tmpdir(), "ft-concurrent-indexes-"));
    await admin.unsafe(`DROP TABLE IF EXISTS ${TABLE} CASCADE`);
    await admin.unsafe(`DROP TABLE IF EXISTS ${OTHER_TABLE} CASCADE`);
    await admin.unsafe(`DROP TABLE IF EXISTS ${VIEW_ONLY_TABLE} CASCADE`);
    await admin.unsafe(`DROP VIEW IF EXISTS public."idx_concurrent_occupied_by_view"`);
    await admin.unsafe(`DROP SCHEMA IF EXISTS ${OTHER_SCHEMA} CASCADE`);
    await admin.unsafe(`CREATE TABLE ${TABLE} (id serial PRIMARY KEY, a int, b int, c text)`);
    await admin.unsafe(`CREATE TABLE ${OTHER_TABLE} (id serial PRIMARY KEY, a int, b int)`);
    await admin.unsafe(`CREATE SCHEMA ${OTHER_SCHEMA}`);
    await admin.unsafe(`CREATE TABLE ${OTHER_SCHEMA}.${OFF_PATH_TABLE} (id serial PRIMARY KEY, a int, b int)`);
    await admin.unsafe("DROP TABLE IF EXISTS drizzle.__concurrent_index_migrations");
  });

  afterEach(async () => {
    await admin?.unsafe(`DROP TABLE IF EXISTS ${TABLE} CASCADE`);
    await admin?.unsafe(`DROP TABLE IF EXISTS ${OTHER_TABLE} CASCADE`);
    await admin?.unsafe(`DROP TABLE IF EXISTS ${VIEW_ONLY_TABLE} CASCADE`);
    await admin?.unsafe(`DROP VIEW IF EXISTS public."idx_concurrent_occupied_by_view"`);
    await admin?.unsafe(`DROP SCHEMA IF EXISTS ${OTHER_SCHEMA} CASCADE`);
    await admin?.unsafe("DROP TABLE IF EXISTS drizzle.__concurrent_index_migrations");
    await admin?.end();
    rmSync(directory, { recursive: true, force: true });
  });

  it("applies pending files in filename order and records them in the ledger", async () => {
    writeMigration(directory, "0002_b.sql", [
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_concurrent_b" ON public.concurrent_indexes_test ("b");',
    ]);
    writeMigration(directory, "0001_a.sql", [
      "-- first file",
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_concurrent_a" ON public.concurrent_indexes_test ("a");',
    ]);
    writeFileSync(join(directory, "notes.txt"), "ignored");

    const summary = await runConcurrentIndexMigrations(requireDatabaseUrl(), { directory });

    expect(summary).toEqual({ applied: ["0001_a.sql", "0002_b.sql"], skipped: 0 });
    const ledger = await admin.unsafe<Array<{ name: string; applied_at: Date }>>(
      "SELECT name, applied_at FROM drizzle.__concurrent_index_migrations ORDER BY name",
    );
    expect(ledger.map((row) => row.name)).toEqual(["0001_a.sql", "0002_b.sql"]);
    expect(ledger.every((row) => row.applied_at instanceof Date)).toBe(true);
    expect(await queryIndex("idx_concurrent_a")).toMatchObject({ indisvalid: true, indisready: true });
    expect(await queryIndex("idx_concurrent_b")).toMatchObject({ indisvalid: true, indisready: true });
  });

  it("skips files already recorded in the ledger", async () => {
    writeMigration(directory, "0001_once.sql", [
      'CREATE INDEX CONCURRENTLY "idx_concurrent_once" ON public.concurrent_indexes_test ("a");',
    ]);

    const first = await runConcurrentIndexMigrations(requireDatabaseUrl(), { directory });
    expect(first).toEqual({ applied: ["0001_once.sql"], skipped: 0 });

    const second = await runConcurrentIndexMigrations(requireDatabaseUrl(), { directory });
    expect(second).toEqual({ applied: [], skipped: 1 });
    expect(await queryIndex("idx_concurrent_once")).toMatchObject({ indisvalid: true, indisready: true });
  });

  it("waits for the migration advisory lock and releases it after the run", async () => {
    writeMigration(directory, "0001_lock.sql", [
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_concurrent_lock" ON public.concurrent_indexes_test ("a");',
    ]);

    const databaseUrl = requireDatabaseUrl();
    const holder = postgres(databaseUrl, { max: 1, ...sslOptions(databaseUrl) });
    try {
      await holder.unsafe("SELECT pg_advisory_lock(hashtext('drizzle_migrations'))");
      const run = runConcurrentIndexMigrations(databaseUrl, {
        directory,
        lockTimeoutMs: 5_000,
        lockPollIntervalMs: 25,
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      await holder.unsafe("SELECT pg_advisory_unlock(hashtext('drizzle_migrations'))");
      await expect(run).resolves.toEqual({ applied: ["0001_lock.sql"], skipped: 0 });
    } finally {
      await holder.end();
    }

    const probe = postgres(databaseUrl, { max: 1, ...sslOptions(databaseUrl) });
    try {
      const rows = await probe.unsafe<Array<{ acquired: boolean }>>(
        "SELECT pg_try_advisory_lock(hashtext('drizzle_migrations')) AS acquired",
      );
      expect(rows[0]?.acquired).toBe(true);
      await probe.unsafe("SELECT pg_advisory_unlock(hashtext('drizzle_migrations'))");
    } finally {
      await probe.end();
    }
  });

  it("times out with a contention error when the migration advisory lock stays held", async () => {
    writeMigration(directory, "0001_blocked.sql", [
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_concurrent_blocked" ON public.concurrent_indexes_test ("a");',
    ]);

    const databaseUrl = requireDatabaseUrl();
    const holder = postgres(databaseUrl, { max: 1, ...sslOptions(databaseUrl) });
    try {
      await holder.unsafe("SELECT pg_advisory_lock(hashtext('drizzle_migrations'))");
      await expect(
        runConcurrentIndexMigrations(databaseUrl, {
          directory,
          lockTimeoutMs: 100,
          lockPollIntervalMs: 20,
        }),
      ).rejects.toThrow(/concurrent index migration lock contention.*hashtext\('drizzle_migrations'\)/);
    } finally {
      await holder.unsafe("SELECT pg_advisory_unlock(hashtext('drizzle_migrations'))");
      await holder.end();
    }

    expect(await queryIndex("idx_concurrent_blocked")).toBeUndefined();
  });

  it("drops and recreates a pre-existing invalid index", async () => {
    await admin.unsafe(`INSERT INTO ${TABLE} (a) VALUES (1), (1)`);
    await expect(
      admin.unsafe(`CREATE UNIQUE INDEX CONCURRENTLY "idx_concurrent_invalid" ON ${TABLE} ("a")`),
    ).rejects.toThrow(/could not create unique index|duplicate key/);
    expect(await queryIndex("idx_concurrent_invalid")).toMatchObject({ indisvalid: false });

    await admin.unsafe(`DELETE FROM ${TABLE} WHERE id <> (SELECT min(id) FROM ${TABLE})`);
    writeMigration(directory, "0001_recreate.sql", [
      'CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "idx_concurrent_invalid"',
      `  ON public.${TABLE} ("a");`,
    ]);

    const summary = await runConcurrentIndexMigrations(requireDatabaseUrl(), { directory });

    expect(summary).toEqual({ applied: ["0001_recreate.sql"], skipped: 0 });
    expect(await queryIndex("idx_concurrent_invalid")).toMatchObject({ indisvalid: true, indisready: true });
    const ledger = await admin.unsafe<Array<{ name: string }>>(
      "SELECT name FROM drizzle.__concurrent_index_migrations",
    );
    expect(ledger.map((row) => row.name)).toEqual(["0001_recreate.sql"]);
  });

  it("does not drop a same-named invalid index on another table", async () => {
    await admin.unsafe(`INSERT INTO ${OTHER_TABLE} (a) VALUES (1), (1)`);
    await expect(
      admin.unsafe(`CREATE UNIQUE INDEX CONCURRENTLY "idx_concurrent_other_invalid" ON ${OTHER_TABLE} ("a")`),
    ).rejects.toThrow(/could not create unique index|duplicate key/);
    expect(await queryIndex("idx_concurrent_other_invalid")).toMatchObject({ indisvalid: false });

    writeMigration(directory, "0001_other_invalid.sql", [
      'CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "idx_concurrent_other_invalid"',
      `  ON public.${TABLE} ("a");`,
    ]);

    await expect(runConcurrentIndexMigrations(requireDatabaseUrl(), { directory })).rejects.toThrow(
      /Concurrent index migration "0001_other_invalid\.sql" failed: index name "idx_concurrent_other_invalid" is already occupied in schema "public" by index "public\.concurrent_indexes_other_test"/,
    );
    expect(await queryIndex("idx_concurrent_other_invalid")).toMatchObject({ indisvalid: false });
    const ledger = await admin.unsafe<Array<{ name: string }>>(
      "SELECT name FROM drizzle.__concurrent_index_migrations WHERE name = '0001_other_invalid.sql'",
    );
    expect(ledger).toHaveLength(0);
  });

  it("rejects a same-named valid index on another table when the target index is missing", async () => {
    await admin.unsafe(`CREATE INDEX CONCURRENTLY "idx_concurrent_other_valid" ON ${OTHER_TABLE} ("a")`);
    writeMigration(directory, "0001_other_valid.sql", [
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_concurrent_other_valid"',
      `  ON public.${TABLE} ("a");`,
    ]);

    await expect(runConcurrentIndexMigrations(requireDatabaseUrl(), { directory })).rejects.toThrow(
      /Concurrent index migration "0001_other_valid\.sql" failed: index name "idx_concurrent_other_valid" is already occupied in schema "public" by index "public\.concurrent_indexes_other_test"/,
    );
    expect(await queryIndex("idx_concurrent_other_valid")).toMatchObject({ indisvalid: true, indisready: true });
    const ledger = await admin.unsafe<Array<{ name: string }>>(
      "SELECT name FROM drizzle.__concurrent_index_migrations WHERE name = '0001_other_valid.sql'",
    );
    expect(ledger).toHaveLength(0);
  });

  it("fails closed on an unqualified table name before running any cleanup", async () => {
    await admin.unsafe(`CREATE TABLE ${OTHER_SCHEMA}.${TABLE} (id serial PRIMARY KEY, a int, b int)`);
    await admin.unsafe(`INSERT INTO ${TABLE} (a) VALUES (1), (1)`);
    await expect(
      admin.unsafe(`CREATE UNIQUE INDEX CONCURRENTLY "idx_concurrent_ambiguous" ON ${TABLE} ("a")`),
    ).rejects.toThrow(/could not create unique index|duplicate key/);
    expect(await queryIndex("idx_concurrent_ambiguous")).toMatchObject({ indisvalid: false });

    writeMigration(directory, "0001_ambiguous.sql", [
      'CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "idx_concurrent_ambiguous" ON "concurrent_indexes_test" ("a");',
    ]);

    await expect(runConcurrentIndexMigrations(requireDatabaseUrl(), { directory })).rejects.toThrow(
      /Concurrent index migration "0001_ambiguous\.sql".*unqualified table "concurrent_indexes_test".*qualify it as schema\.table/,
    );
    // The invalid index is a cleanup candidate; fail-closed must leave it untouched.
    expect(await queryIndex("idx_concurrent_ambiguous")).toMatchObject({ indisvalid: false });
    const ledger = await admin.unsafe<Array<{ name: string }>>(
      "SELECT name FROM drizzle.__concurrent_index_migrations WHERE name = '0001_ambiguous.sql'",
    );
    expect(ledger).toHaveLength(0);
  });

  it("fails closed on an unqualified name even when exactly one table matches", async () => {
    writeMigration(directory, "0001_view_ambiguous.sql", [
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_concurrent_view_ambiguous" ON "concurrent_indexes_other_test" ("a");',
    ]);

    await expect(runConcurrentIndexMigrations(requireDatabaseUrl(), { directory })).rejects.toThrow(
      /unqualified table "concurrent_indexes_other_test".*qualify it as schema\.table/,
    );
    expect(await queryIndex("idx_concurrent_view_ambiguous")).toBeUndefined();
    const ledger = await admin.unsafe<Array<{ name: string }>>(
      "SELECT name FROM drizzle.__concurrent_index_migrations WHERE name = '0001_view_ambiguous.sql'",
    );
    expect(ledger).toHaveLength(0);
  });

  it("does not drop cleanup candidates for an unqualified table outside the search_path", async () => {
    const offPathTable = `${OTHER_SCHEMA}.${OFF_PATH_TABLE}`;
    await admin.unsafe(`INSERT INTO ${offPathTable} (a) VALUES (1), (1)`);
    await expect(
      admin.unsafe(`CREATE UNIQUE INDEX CONCURRENTLY "idx_concurrent_off_path" ON ${offPathTable} ("a")`),
    ).rejects.toThrow(/could not create unique index|duplicate key/);
    expect(await queryIndex("idx_concurrent_off_path")).toMatchObject({ indisvalid: false });

    writeMigration(directory, "0001_off_path.sql", [
      `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "idx_concurrent_off_path" ON "${OFF_PATH_TABLE}" ("a");`,
    ]);

    await expect(runConcurrentIndexMigrations(requireDatabaseUrl(), { directory })).rejects.toThrow(
      /Concurrent index migration "0001_off_path\.sql".*unqualified table "concurrent_indexes_off_path".*qualify it as schema\.table/,
    );
    expect(await queryIndex("idx_concurrent_off_path")).toMatchObject({ indisvalid: false });
    const ledger = await admin.unsafe<Array<{ name: string }>>(
      "SELECT name FROM drizzle.__concurrent_index_migrations WHERE name = '0001_off_path.sql'",
    );
    expect(ledger).toHaveLength(0);
  });

  it("fails closed and leaves the file unrecorded when a valid same-named index has different keys", async () => {
    await admin.unsafe(`CREATE INDEX CONCURRENTLY "idx_concurrent_keys" ON public.${TABLE} ("b")`);
    writeMigration(directory, "0001_key_mismatch.sql", [
      `CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_concurrent_keys" ON public.${TABLE} ("a");`,
    ]);

    await expect(runConcurrentIndexMigrations(requireDatabaseUrl(), { directory })).rejects.toThrow(
      /Concurrent index migration "0001_key_mismatch\.sql".*index "idx_concurrent_keys" on table "public\.concurrent_indexes_test" already exists with a different definition \(expected "USING btree \(a\)" \(not unique\), actual .*USING btree \(b\).*file "0001_key_mismatch\.sql" was not recorded/,
    );
    expect(await queryIndex("idx_concurrent_keys")).toMatchObject({ indisvalid: true, indisready: true });
    const ledger = await admin.unsafe<Array<{ name: string }>>(
      "SELECT name FROM drizzle.__concurrent_index_migrations WHERE name = '0001_key_mismatch.sql'",
    );
    expect(ledger).toHaveLength(0);
  });

  it("fails closed and leaves the file unrecorded when a valid same-named index has different uniqueness", async () => {
    await admin.unsafe(`CREATE INDEX CONCURRENTLY "idx_concurrent_unique" ON public.${TABLE} ("a")`);
    writeMigration(directory, "0001_uniqueness_mismatch.sql", [
      `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "idx_concurrent_unique" ON public.${TABLE} ("a");`,
    ]);

    await expect(runConcurrentIndexMigrations(requireDatabaseUrl(), { directory })).rejects.toThrow(
      /Concurrent index migration "0001_uniqueness_mismatch\.sql".*index "idx_concurrent_unique" on table "public\.concurrent_indexes_test" already exists with a different definition \(expected "USING btree \(a\)" UNIQUE, actual .*CREATE INDEX.*USING btree \(a\).*file "0001_uniqueness_mismatch\.sql" was not recorded/,
    );
    expect(await queryIndex("idx_concurrent_unique")).toMatchObject({ indisvalid: true, indisready: true });
    const ledger = await admin.unsafe<Array<{ name: string }>>(
      "SELECT name FROM drizzle.__concurrent_index_migrations WHERE name = '0001_uniqueness_mismatch.sql'",
    );
    expect(ledger).toHaveLength(0);
  });

  it("records the file when a valid same-named index already matches the definition", async () => {
    await admin.unsafe(`CREATE INDEX CONCURRENTLY "idx_concurrent_existing" ON public.${TABLE} ("a")`);
    writeMigration(directory, "0001_existing.sql", [
      `CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_concurrent_existing" ON public.${TABLE} ("a");`,
    ]);

    await expect(runConcurrentIndexMigrations(requireDatabaseUrl(), { directory })).resolves.toEqual({
      applied: ["0001_existing.sql"],
      skipped: 0,
    });
    const ledger = await admin.unsafe<Array<{ name: string }>>(
      "SELECT name FROM drizzle.__concurrent_index_migrations",
    );
    expect(ledger.map((row) => row.name)).toEqual(["0001_existing.sql"]);
  });

  it("accepts a pre-created partial index whose predicate PostgreSQL re-renders", async () => {
    await admin.unsafe(
      `CREATE INDEX CONCURRENTLY "idx_concurrent_partial" ON public.${TABLE} ("a") WHERE "b" IS NOT NULL`,
    );
    writeMigration(directory, "0001_partial.sql", [
      `CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_concurrent_partial" ON public.${TABLE} ("a") WHERE "b" IS NOT NULL;`,
    ]);

    await expect(runConcurrentIndexMigrations(requireDatabaseUrl(), { directory })).resolves.toEqual({
      applied: ["0001_partial.sql"],
      skipped: 0,
    });
  });

  it("accepts a pre-created predicate index whose string literal PostgreSQL casts", async () => {
    await admin.unsafe(
      `CREATE INDEX CONCURRENTLY "idx_concurrent_literal" ON public.${TABLE} ("a") WHERE "c" = 'pending'`,
    );
    writeMigration(directory, "0001_literal.sql", [
      `CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_concurrent_literal" ON public.${TABLE} ("a") ` +
        `WHERE "c" = 'pending';`,
    ]);

    await expect(runConcurrentIndexMigrations(requireDatabaseUrl(), { directory })).resolves.toEqual({
      applied: ["0001_literal.sql"],
      skipped: 0,
    });
  });

  it("does not treat a same-named view as a qualified table", async () => {
    writeMigration(directory, "0001_view_qualified.sql", [
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_concurrent_view_qualified" ON information_schema.columns ("table_name");',
    ]);

    await expect(runConcurrentIndexMigrations(requireDatabaseUrl(), { directory })).rejects.toThrow(
      /Concurrent index migration "0001_view_qualified\.sql" failed: cannot create index on relation "columns"/,
    );
    expect(await queryIndex("idx_concurrent_view_qualified")).toBeUndefined();
  });

  it("preserves an existing mismatched index when a replacement file drops it first", async () => {
    await admin.unsafe(`CREATE INDEX CONCURRENTLY "idx_concurrent_replace" ON public.${TABLE} ("b")`);
    writeMigration(directory, "0001_replacement_mismatch.sql", [
      'DROP INDEX CONCURRENTLY IF EXISTS public."idx_concurrent_replace";',
      "--> statement-breakpoint",
      `CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_concurrent_replace" ON public.${TABLE} ("a");`,
    ]);

    await expect(runConcurrentIndexMigrations(requireDatabaseUrl(), { directory })).rejects.toThrow(
      /Concurrent index migration "0001_replacement_mismatch\.sql" failed: index "idx_concurrent_replace" on table "public\.concurrent_indexes_test" already exists with a different definition.*before any forward DDL/,
    );
    expect(await queryIndex("idx_concurrent_replace")).toMatchObject({ indisvalid: true, indisready: true });
    expect(await queryIndexDefinition("idx_concurrent_replace")).toContain("USING btree (b)");
    const ledger = await admin.unsafe<Array<{ name: string }>>(
      "SELECT name FROM drizzle.__concurrent_index_migrations WHERE name = '0001_replacement_mismatch.sql'",
    );
    expect(ledger).toHaveLength(0);
  });

  it("runs the replacement preflight before the runbook's CREATE-then-DROP order", async () => {
    await admin.unsafe(`CREATE INDEX CONCURRENTLY "idx_concurrent_replace" ON public.${TABLE} ("b")`);
    await admin.unsafe(`CREATE INDEX CONCURRENTLY "idx_concurrent_replace_old" ON public.${TABLE} ("c")`);
    writeMigration(directory, "0001_runbook_replacement.sql", [
      `CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_concurrent_replace" ON public.${TABLE} ("a");`,
      "--> statement-breakpoint",
      'DROP INDEX CONCURRENTLY IF EXISTS public."idx_concurrent_replace_old";',
    ]);

    await expect(runConcurrentIndexMigrations(requireDatabaseUrl(), { directory })).rejects.toThrow(
      /Concurrent index migration "0001_runbook_replacement\.sql" failed: index "idx_concurrent_replace" on table "public\.concurrent_indexes_test" already exists with a different definition.*before any forward DDL/,
    );
    expect(await queryIndexDefinition("idx_concurrent_replace")).toContain("USING btree (b)");
    expect(await queryIndexDefinition("idx_concurrent_replace_old")).toContain("USING btree (c)");
    const ledger = await admin.unsafe<Array<{ name: string }>>(
      "SELECT name FROM drizzle.__concurrent_index_migrations WHERE name = '0001_runbook_replacement.sql'",
    );
    expect(ledger).toHaveLength(0);
  });

  it("rejects the runbook replacement before any DDL when another table's index holds the new name", async () => {
    await admin.unsafe(`CREATE INDEX CONCURRENTLY "idx_concurrent_collision_old" ON public.${TABLE} ("c")`);
    await admin.unsafe(`CREATE INDEX CONCURRENTLY "idx_concurrent_collision_new" ON public.${OTHER_TABLE} ("a")`);
    writeMigration(directory, "0001_collision.sql", [
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_concurrent_collision_new"',
      `  ON public.${TABLE} ("a");`,
      "--> statement-breakpoint",
      'DROP INDEX CONCURRENTLY IF EXISTS public."idx_concurrent_collision_old";',
      "-- rollback",
      'DROP INDEX CONCURRENTLY IF EXISTS public."idx_concurrent_collision_new";',
    ]);

    const statements: string[] = [];
    vi.resetModules();
    vi.doMock("postgres", () => ({
      default: postgresRecordingUnsafe(statements, postgres),
    }));
    const { runConcurrentIndexMigrations: runRecordingStatements } = await import("../db/concurrent-indexes.js");

    try {
      await expect(runRecordingStatements(requireDatabaseUrl(), { directory })).rejects.toThrow(
        /Concurrent index migration "0001_collision\.sql" failed: index name "idx_concurrent_collision_new" is already occupied in schema "public" by index "public\.concurrent_indexes_other_test";.*before any forward DDL/,
      );
    } finally {
      vi.doUnmock("postgres");
      vi.resetModules();
    }

    const publicIndexStatements = statements.filter(
      (statement) =>
        /^\s*(?:CREATE\s+(?:UNIQUE\s+)?INDEX|DROP\s+INDEX)\b/i.test(statement) && /\bpublic\./i.test(statement),
    );
    expect(publicIndexStatements).toHaveLength(0);

    expect(await queryIndexOnTable("idx_concurrent_collision_old", "public", TABLE)).toMatchObject({
      indisvalid: true,
      indisready: true,
    });
    expect(await queryIndexOnTable("idx_concurrent_collision_new", "public", TABLE)).toBeUndefined();
    expect(await queryIndexOnTable("idx_concurrent_collision_new", "public", OTHER_TABLE)).toMatchObject({
      indisvalid: true,
      indisready: true,
    });
    const ledger = await admin.unsafe<Array<{ name: string }>>(
      "SELECT name FROM drizzle.__concurrent_index_migrations WHERE name = '0001_collision.sql'",
    );
    expect(ledger).toHaveLength(0);
  });

  it("rejects an index name occupied by a non-index relation in the same schema", async () => {
    await admin.unsafe(`CREATE VIEW public."idx_concurrent_occupied_by_view" AS SELECT 1 AS "a"`);
    writeMigration(directory, "0001_relation_occupied.sql", [
      `CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_concurrent_occupied_by_view" ON public.${TABLE} ("a");`,
    ]);

    await expect(runConcurrentIndexMigrations(requireDatabaseUrl(), { directory })).rejects.toThrow(
      /index name "idx_concurrent_occupied_by_view" is already occupied in schema "public" by view \(relkind "v"\)/,
    );
    expect(await queryIndexOnTable("idx_concurrent_occupied_by_view", "public", TABLE)).toBeUndefined();
    const ledger = await admin.unsafe<Array<{ name: string }>>(
      "SELECT name FROM drizzle.__concurrent_index_migrations WHERE name = '0001_relation_occupied.sql'",
    );
    expect(ledger).toHaveLength(0);
  });

  it("accepts a same-named same-definition index already on the target table", async () => {
    await admin.unsafe(`CREATE INDEX CONCURRENTLY "idx_concurrent_self_owned" ON public.${TABLE} ("a")`);
    writeMigration(directory, "0001_self_owned.sql", [
      `CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_concurrent_self_owned" ON public.${TABLE} ("a");`,
      "--> statement-breakpoint",
      `DROP INDEX CONCURRENTLY IF EXISTS public."idx_concurrent_self_owned_old";`,
    ]);
    await admin.unsafe(`CREATE INDEX CONCURRENTLY "idx_concurrent_self_owned_old" ON public.${TABLE} ("c")`);

    await expect(runConcurrentIndexMigrations(requireDatabaseUrl(), { directory })).resolves.toEqual({
      applied: ["0001_self_owned.sql"],
      skipped: 0,
    });
    expect(await queryIndexOnTable("idx_concurrent_self_owned", "public", TABLE)).toMatchObject({
      indisvalid: true,
      indisready: true,
    });
    expect(await queryIndexOnTable("idx_concurrent_self_owned_old", "public", TABLE)).toBeUndefined();
  });

  it("runs a replacement whose new name is unused, then records it", async () => {
    await admin.unsafe(`CREATE INDEX CONCURRENTLY "idx_concurrent_free_old" ON public.${TABLE} ("c")`);
    writeMigration(directory, "0001_free_name.sql", [
      `CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_concurrent_free_new" ON public.${TABLE} ("a");`,
      "--> statement-breakpoint",
      'DROP INDEX CONCURRENTLY IF EXISTS public."idx_concurrent_free_old";',
    ]);

    await expect(runConcurrentIndexMigrations(requireDatabaseUrl(), { directory })).resolves.toEqual({
      applied: ["0001_free_name.sql"],
      skipped: 0,
    });
    expect(await queryIndexOnTable("idx_concurrent_free_new", "public", TABLE)).toMatchObject({
      indisvalid: true,
      indisready: true,
    });
    expect(await queryIndexOnTable("idx_concurrent_free_old", "public", TABLE)).toBeUndefined();
    const ledger = await admin.unsafe<Array<{ name: string }>>(
      "SELECT name FROM drizzle.__concurrent_index_migrations",
    );
    expect(ledger.map((row) => row.name)).toEqual(["0001_free_name.sql"]);
  });

  it("proves a definition mismatch sends no public CREATE or DROP INDEX statements", async () => {
    await admin.unsafe(`CREATE INDEX CONCURRENTLY "idx_concurrent_replace" ON public.${TABLE} ("b")`);
    writeMigration(directory, "0001_replacement_mismatch.sql", [
      'DROP INDEX CONCURRENTLY IF EXISTS public."idx_concurrent_replace";',
      "--> statement-breakpoint",
      `CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_concurrent_replace" ON public.${TABLE} ("a");`,
    ]);

    const statements: string[] = [];
    try {
      vi.resetModules();
      vi.doMock("postgres", () => ({
        default: postgresRecordingUnsafe(statements, postgres),
      }));
      const { runConcurrentIndexMigrations: runRecordingStatements } = await import("../db/concurrent-indexes.js");

      await expect(runRecordingStatements(requireDatabaseUrl(), { directory })).rejects.toThrow(
        /Concurrent index migration "0001_replacement_mismatch\.sql" failed: index "idx_concurrent_replace" on table "public\.concurrent_indexes_test" already exists with a different definition.*before any forward DDL/,
      );

      const indexStatements = statements.filter((statement) =>
        /^\s*(?:CREATE\s+(?:UNIQUE\s+)?INDEX|DROP\s+INDEX)\b/i.test(statement),
      );
      const publicIndexStatements = indexStatements.filter(
        (statement) => /\bpublic\./i.test(statement) || /\bidx_concurrent_replace\b/i.test(statement),
      );
      const probeCreateStatements = indexStatements.filter((statement) =>
        /^CREATE\s+(?:UNIQUE\s+)?INDEX\b/i.test(statement),
      );
      const dropIndexStatements = indexStatements.filter((statement) => /^DROP\s+INDEX\b/i.test(statement));

      expect(statements.some((statement) => /^CREATE\s+TEMP\s+TABLE\b/i.test(statement))).toBe(true);
      expect(
        statements.some((statement) => /^CREATE\s+(?:UNIQUE\s+)?INDEX\b.*\bON\s+"ft_probe_table_/i.test(statement)),
      ).toBe(true);
      expect(statements.some((statement) => /^DROP\s+TABLE\s+IF\s+EXISTS\s+pg_temp\./i.test(statement))).toBe(true);
      expect(publicIndexStatements).toHaveLength(0);
      expect(dropIndexStatements).toHaveLength(0);
      expect(probeCreateStatements.filter((statement) => !/\bON\s+"ft_probe_table_/i.test(statement))).toHaveLength(0);
    } finally {
      vi.doUnmock("postgres");
      vi.resetModules();
    }

    expect(await queryIndex("idx_concurrent_replace")).toMatchObject({ indisvalid: true, indisready: true });
    expect(await queryIndexDefinition("idx_concurrent_replace")).toContain("USING btree (b)");
    const ledger = await admin.unsafe<Array<{ name: string }>>(
      "SELECT name FROM drizzle.__concurrent_index_migrations WHERE name = '0001_replacement_mismatch.sql'",
    );
    expect(ledger).toHaveLength(0);
  });

  it("does not drop a same-named persistent table when CREATE TEMP TABLE fails", async () => {
    const databaseUrl = new URL(requireDatabaseUrl());
    const databaseName = decodeURIComponent(databaseUrl.pathname.slice(1));
    const role = "ft_probe_no_select";
    const rolePassword = randomUUID();
    const limitedUrl = `${databaseUrl.protocol}//${role}:${rolePassword}@${databaseUrl.host}${databaseUrl.pathname}`;
    let persistentName: string | undefined;

    try {
      await admin.unsafe(`REASSIGN OWNED BY ${role} TO CURRENT_USER`).catch(() => undefined);
      await admin.unsafe(`DROP OWNED BY ${role}`).catch(() => undefined);
      await admin.unsafe(`DROP ROLE IF EXISTS ${role}`);
      await admin.unsafe(`CREATE ROLE ${role} LOGIN PASSWORD '${rolePassword}'`);
      await admin.unsafe(`GRANT CONNECT, CREATE, TEMP ON DATABASE ${databaseName} TO ${role}`);
      await admin.unsafe(`GRANT USAGE, CREATE ON SCHEMA public TO ${role}`);
      await admin.unsafe(`GRANT USAGE, CREATE ON SCHEMA drizzle TO ${role}`);
      await admin.unsafe(`CREATE INDEX CONCURRENTLY "idx_concurrent_probe_fail" ON public.${TABLE} ("a")`);
      writeMigration(directory, "0001_temp_failure.sql", [
        `CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_concurrent_probe_fail" ON public.${TABLE} ("a");`,
      ]);

      vi.resetModules();
      vi.doMock("postgres", () => ({
        default: (url: string, options?: Parameters<typeof postgres>[1]) => {
          const client = postgres(url, options);
          return new Proxy(client, {
            get(target, property) {
              if (property !== "unsafe") return Reflect.get(target, property);
              return async (
                query: string,
                parameters?: Parameters<typeof postgres>[1] extends never ? never : unknown[],
              ) => {
                const match = /^CREATE\s+TEMP\s+TABLE\s+("(?:[^"]|"")+")/i.exec(query.trim());
                if (match?.[1] && !persistentName) {
                  persistentName = match[1].slice(1, -1).replace(/""/g, '"');
                  await admin.unsafe(`CREATE TABLE public.${quoteIdent(persistentName)} (id integer)`);
                  await admin.unsafe(`ALTER TABLE public.${quoteIdent(persistentName)} OWNER TO ${role}`);
                }
                return target.unsafe(query, parameters as never);
              };
            },
          });
        },
      }));
      const { runConcurrentIndexMigrations: runWithProbeFailure } = await import("../db/concurrent-indexes.js");

      await expect(runWithProbeFailure(limitedUrl, { directory, lockTimeoutMs: 5_000 })).rejects.toThrow(
        /Concurrent index migration "0001_temp_failure\.sql" failed: permission denied for table/,
      );
      expect(persistentName).toBe("ft_probe_table___ft_probe_1");
      const persistent = await admin.unsafe<Array<{ exists: boolean }>>(
        `SELECT to_regclass('public.${quoteIdent(persistentName ?? "")}') IS NOT NULL AS exists`,
      );
      expect(persistent[0]?.exists).toBe(true);
      const ledger = await admin.unsafe<Array<{ name: string }>>(
        "SELECT name FROM drizzle.__concurrent_index_migrations WHERE name = '0001_temp_failure.sql'",
      );
      expect(ledger).toHaveLength(0);
    } finally {
      vi.doUnmock("postgres");
      vi.resetModules();
      await admin.unsafe(`REASSIGN OWNED BY ${role} TO CURRENT_USER`).catch(() => undefined);
      await admin.unsafe(`DROP OWNED BY ${role}`).catch(() => undefined);
      if (persistentName) {
        await admin.unsafe(`DROP TABLE IF EXISTS public.${quoteIdent(persistentName)}`);
      }
      await admin.unsafe(`DROP ROLE IF EXISTS ${role}`);
    }
  });

  it("throws and leaves the file unrecorded when a created index stays invalid", async () => {
    writeMigration(directory, "0001_invalid.sql", [
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_concurrent_bad" ON public.concurrent_indexes_test ("a");',
      "--> statement-breakpoint",
      "UPDATE pg_index SET indisvalid = false WHERE indexrelid = 'idx_concurrent_bad'::regclass;",
    ]);

    await expect(runConcurrentIndexMigrations(requireDatabaseUrl(), { directory })).rejects.toThrow(
      /Concurrent index migration "0001_invalid\.sql".*index "idx_concurrent_bad".*invalid/,
    );

    const ledger = await admin.unsafe<Array<{ name: string }>>(
      "SELECT name FROM drizzle.__concurrent_index_migrations WHERE name = '0001_invalid.sql'",
    );
    expect(ledger).toHaveLength(0);
  });

  it("runs rollback statements and deletes the ledger row", async () => {
    writeMigration(directory, "0001_rollback.sql", [
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_concurrent_rb" ON public.concurrent_indexes_test ("a");',
      "-- rollback",
      'DROP INDEX CONCURRENTLY IF EXISTS "idx_concurrent_rb";',
    ]);

    await expect(runConcurrentIndexMigrations(requireDatabaseUrl(), { directory })).resolves.toEqual({
      applied: ["0001_rollback.sql"],
      skipped: 0,
    });
    expect(await queryIndex("idx_concurrent_rb")).toMatchObject({ indisvalid: true });

    await rollbackConcurrentIndexMigration(requireDatabaseUrl(), "0001_rollback", { directory });

    expect(await queryIndex("idx_concurrent_rb")).toBeUndefined();
    const ledger = await admin.unsafe<Array<{ name: string }>>(
      "SELECT name FROM drizzle.__concurrent_index_migrations WHERE name = '0001_rollback.sql'",
    );
    expect(ledger).toHaveLength(0);
    await expect(
      rollbackConcurrentIndexMigration(requireDatabaseUrl(), "0001_rollback.sql", { directory }),
    ).rejects.toThrow(/is not applied/);
  });

  it("rejects rollback for an unknown file or a file without a rollback section", async () => {
    writeMigration(directory, "0001_forward_only.sql", [
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_concurrent_no_rb" ON public.concurrent_indexes_test ("a");',
    ]);

    await expect(
      rollbackConcurrentIndexMigration(requireDatabaseUrl(), "9999_missing.sql", { directory }),
    ).rejects.toThrow(/Unknown concurrent index migration "9999_missing\.sql"/);
    await expect(
      rollbackConcurrentIndexMigration(requireDatabaseUrl(), "0001_forward_only.sql", { directory }),
    ).rejects.toThrow(/has no "-- rollback" section/);
  });
});
