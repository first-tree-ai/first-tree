import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { sslOptions } from "./connection.js";

/**
 * Operator-run, non-transactional lane for large-table index migrations
 * (`CREATE INDEX CONCURRENTLY`). Never invoked from server boot.
 *
 * Files live in `packages/server/drizzle/concurrent/*.sql` and are processed in
 * filename order. Statements are separated by `--> statement-breakpoint`; a
 * standalone `-- rollback` line starts the optional rollback section.
 */

// Same key as migrate.ts `MIGRATION_LOCK_KEY_SQL` so boot preflight and
// operators serialize on the same advisory lock.
const MIGRATION_LOCK_KEY_SQL = "hashtext('drizzle_migrations')";
const DEFAULT_LOCK_TIMEOUT_MS = 15_000;
const DEFAULT_LOCK_POLL_INTERVAL_MS = 250;
const STATEMENT_BREAKPOINT = "--> statement-breakpoint";
const ROLLBACK_MARKER = /^\s*--\s*rollback\s*$/i;
const LEDGER_TABLE = "drizzle.__concurrent_index_migrations";
const MAX_INDEX_ATTEMPTS = 2;

const IDENTIFIER_PATTERN = `(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)`;
const CREATE_INDEX_PATTERN = new RegExp(
  String.raw`^\s*CREATE\s+(UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(${IDENTIFIER_PATTERN})\s+ON\s+(?:ONLY\s+)?(?:(${IDENTIFIER_PATTERN})\s*\.\s*)?(${IDENTIFIER_PATTERN})`,
  "i",
);

type PostgresClient = ReturnType<typeof postgres>;
type IndexTarget = { name: string; table: { schema?: string; name: string } };
type IndexDefinition = IndexTarget & { unique: boolean; tail: string };
type IndexRow = {
  name: string;
  tableSchema: string;
  indisvalid: boolean;
  indisready: boolean;
  indexDef: string;
};
let probeCounter = 0;

export type ConcurrentIndexMigrationOptions = {
  /** Override the advisory-lock timeout. Default 15s. */
  lockTimeoutMs?: number;
  /** Override the poll interval while waiting for the advisory lock. */
  lockPollIntervalMs?: number;
  /** Override the directory containing `*.sql` files (tests/tooling). */
  directory?: string;
};

export type ConcurrentIndexMigrationSummary = {
  /** File names applied in this run, in execution order. */
  applied: string[];
  /** Number of files already recorded in the ledger. */
  skipped: number;
};

export type ParsedConcurrentIndexMigration = {
  name: string;
  statements: string[];
  rollbackStatements: string[];
  hasRollbackSection: boolean;
};

export function parseConcurrentIndexMigration(name: string, sql: string): ParsedConcurrentIndexMigration {
  const lines = sql.split(/\r?\n/);
  const rollbackIndex = lines.findIndex((line) => ROLLBACK_MARKER.test(line));
  const forwardText = rollbackIndex === -1 ? sql : lines.slice(0, rollbackIndex).join("\n");
  const rollbackText = rollbackIndex === -1 ? "" : lines.slice(rollbackIndex + 1).join("\n");

  return {
    name,
    statements: splitStatements(forwardText),
    rollbackStatements: rollbackIndex === -1 ? [] : splitStatements(rollbackText),
    hasRollbackSection: rollbackIndex !== -1,
  };
}

function splitStatements(sql: string): string[] {
  return sql
    .split(STATEMENT_BREAKPOINT)
    .map((statement) => statement.trim())
    .filter((statement) => !isCommentOrEmpty(statement));
}

function stripSqlComments(sql: string): string {
  let result = "";
  let index = 0;
  while (index < sql.length) {
    const pair = sql.slice(index, index + 2);
    if (pair === "--") {
      const newline = sql.indexOf("\n", index + 2);
      index = newline === -1 ? sql.length : newline;
      result += " ";
    } else if (pair === "/*") {
      let depth = 1;
      index += 2;
      while (index < sql.length && depth > 0) {
        const nested = sql.slice(index, index + 2);
        if (nested === "/*") {
          depth += 1;
          index += 2;
        } else if (nested === "*/") {
          depth -= 1;
          index += 2;
        } else {
          index += 1;
        }
      }
      result += " ";
    } else if (sql.charAt(index) === "'" || sql.charAt(index) === '"') {
      const quote = sql.charAt(index);
      const start = index;
      index += 1;
      while (index < sql.length) {
        if (sql.charAt(index) === quote) {
          if (sql.charAt(index + 1) === quote) {
            index += 2;
          } else {
            index += 1;
            break;
          }
        } else {
          index += 1;
        }
      }
      result += sql.slice(start, index);
    } else {
      result += sql.charAt(index);
      index += 1;
    }
  }
  return result;
}

function isCommentOrEmpty(statement: string): boolean {
  const stripped = stripSqlComments(statement).trim();
  return stripped.length === 0 || /^;+$/.test(stripped);
}

export function parseCreateIndexTarget(statement: string): IndexTarget | undefined {
  const parsed = parseIndexDefinition(statement);
  if (!parsed) return undefined;
  return { name: parsed.name, table: parsed.table };
}

function parseIndexDefinition(statement: string): IndexDefinition | undefined {
  const stripped = stripSqlComments(statement);
  const match = CREATE_INDEX_PATTERN.exec(stripped);
  if (!match) return undefined;
  const nameToken = match[2];
  const tableSchemaToken = match[3];
  const tableNameToken = match[4];
  if (!nameToken || !tableNameToken) return undefined;
  return {
    name: decodeIdentifier(nameToken),
    unique: Boolean(match[1]),
    tail: stripped.slice(match[0].length).trim().replace(/;\s*$/, ""),
    table: {
      name: decodeIdentifier(tableNameToken),
      ...(tableSchemaToken ? { schema: decodeIdentifier(tableSchemaToken) } : {}),
    },
  };
}

function decodeIdentifier(token: string): string {
  if (token.startsWith('"')) {
    return token.slice(1, -1).replace(/""/g, '"');
  }
  return token.toLowerCase();
}

function resolveConcurrentIndexesFolder(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const candidate of [
    join(here, "..", "drizzle", "concurrent"),
    join(here, "..", "..", "drizzle", "concurrent"),
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`Cannot locate drizzle/concurrent migrations folder relative to ${here}`);
}

function listMigrationFiles(directory: string): string[] {
  if (!existsSync(directory)) {
    throw new Error(`Concurrent index migrations folder does not exist: ${directory}`);
  }
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".sql"))
    .map((entry) => entry.name)
    .sort();
}

async function acquireAdvisoryLock(client: PostgresClient, timeoutMs: number, pollIntervalMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const rows = await client.unsafe<Array<{ acquired: boolean }>>(
      `SELECT pg_try_advisory_lock(${MIGRATION_LOCK_KEY_SQL}) AS acquired`,
    );
    if (rows[0]?.acquired) return;

    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new Error(
        `concurrent index migration lock contention — another process holds advisory lock ${MIGRATION_LOCK_KEY_SQL} ` +
          `after ${timeoutMs}ms`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(pollIntervalMs, remaining)));
  }
}

async function withAdvisoryLock<T>(
  databaseUrl: string,
  options: ConcurrentIndexMigrationOptions,
  fn: (client: PostgresClient) => Promise<T>,
): Promise<T> {
  const timeoutMs = Math.max(0, options.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS);
  const pollIntervalMs = Math.max(1, options.lockPollIntervalMs ?? DEFAULT_LOCK_POLL_INTERVAL_MS);
  const client = postgres(databaseUrl, { max: 1, onnotice: () => {}, ...sslOptions(databaseUrl) });
  let acquired = false;
  try {
    await acquireAdvisoryLock(client, timeoutMs, pollIntervalMs);
    acquired = true;
    return await fn(client);
  } finally {
    try {
      if (acquired) {
        await client.unsafe(`SELECT pg_advisory_unlock(${MIGRATION_LOCK_KEY_SQL})`);
      }
    } finally {
      await client.end();
    }
  }
}

async function ensureLedger(client: PostgresClient): Promise<void> {
  await client.unsafe("CREATE SCHEMA IF NOT EXISTS drizzle");
  await client.unsafe(
    `CREATE TABLE IF NOT EXISTS ${LEDGER_TABLE} (
      name text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`,
  );
}

async function fetchAppliedNames(client: PostgresClient): Promise<Set<string>> {
  const rows = await client.unsafe<Array<{ name: string }>>(`SELECT name FROM ${LEDGER_TABLE}`);
  return new Set(rows.map((row) => row.name));
}

type QualifiedIndexTarget = IndexTarget & { table: { schema: string; name: string } };

function requireQualifiedTable(target: IndexTarget, fileName: string): QualifiedIndexTarget {
  if (!target.table.schema) {
    throw new Error(
      `Concurrent index migration "${fileName}" targets unqualified table "${target.table.name}" for index ` +
        `"${target.name}"; qualify it as schema.table (for example public.${target.table.name})`,
    );
  }
  return { ...target, table: { schema: target.table.schema, name: target.table.name } };
}

function findIndexDefTail(clientIndexDef: string): { unique: boolean; tail: string } | undefined {
  const stripped = stripSqlComments(clientIndexDef);
  const match = CREATE_INDEX_PATTERN.exec(stripped);
  if (!match) return undefined;
  return { unique: Boolean(match[1]), tail: stripped.slice(match[0].length).trim() };
}

/**
 * Ask PostgreSQL to render the migration's expected index definition instead
 * of normalizing file text by hand. The probe index is built on an empty
 * `LIKE` temp table (same column names/types, no indexes), so the resulting
 * `pg_get_indexdef()` text is directly comparable to the real table's index.
 */
async function expectedIndexDef(
  client: PostgresClient,
  target: IndexDefinition,
  qualified: QualifiedIndexTarget,
): Promise<{ unique: boolean; tail: string }> {
  probeCounter += 1;
  const suffix = `__ft_probe_${probeCounter}`;
  const tempTableName = `ft_probe_table_${suffix}`;
  const tempTable = quoteIdentifier(tempTableName);
  const probeIndex = `ft_probe_index_${suffix}`;
  const tableName = `${quoteIdentifier(qualified.table.schema)}.${quoteIdentifier(qualified.table.name)}`;
  // Set only after CREATE TEMP TABLE succeeds: a failed probe must not issue
  // any DROP, and an unqualified DROP could hit a persistent table of that name.
  let created = false;
  let result: { unique: boolean; tail: string } | undefined;
  let primaryError: unknown;
  let cleanupError: unknown;
  try {
    await client.unsafe(`CREATE TEMP TABLE ${tempTable} (LIKE ${tableName})`);
    created = true;
    await client.unsafe(
      `CREATE ${target.unique ? "UNIQUE " : ""}INDEX ${probeIndex} ON ${tempTable} ${target.tail}`.trim(),
    );
    const rows = await client.unsafe<Array<{ indexDef: string }>>(
      `SELECT pg_get_indexdef($1::regclass) AS "indexDef"`,
      [probeIndex],
    );
    const indexDef = rows[0]?.indexDef;
    const parsed = indexDef ? findIndexDefTail(indexDef) : undefined;
    if (!parsed) {
      throw new Error(`cannot render the expected definition of index "${target.name}" via PostgreSQL`);
    }
    result = parsed;
  } catch (error) {
    primaryError = error;
  } finally {
    if (created) {
      try {
        await client.unsafe(`DROP TABLE IF EXISTS pg_temp.${quoteIdentifier(tempTableName)}`);
      } catch (error) {
        cleanupError = error;
      }
    }
  }

  if (primaryError) throw primaryError;
  if (cleanupError) throw cleanupError;
  if (!result) throw new Error(`cannot render the expected definition of index "${target.name}" via PostgreSQL`);
  return result;
}

function sameIndexDefinition(
  expected: { unique: boolean; tail: string },
  actual: { unique: boolean; tail: string },
): boolean {
  return expected.unique === actual.unique && expected.tail === actual.tail;
}

async function findIndex(client: PostgresClient, target: QualifiedIndexTarget): Promise<IndexRow | undefined> {
  const rows = await client.unsafe<IndexRow[]>(
    `SELECT ic.relname AS name, tn.nspname AS "tableSchema", i.indisvalid, i.indisready, pg_get_indexdef(i.indexrelid) AS "indexDef"
     FROM pg_index i
     JOIN pg_class tc ON tc.oid = i.indrelid
     JOIN pg_namespace tn ON tn.oid = tc.relnamespace
     JOIN pg_class ic ON ic.oid = i.indexrelid
     WHERE tc.relname = $1 AND tn.nspname = $2 AND ic.relname = $3`,
    [target.table.name, target.table.schema, target.name],
  );
  const row = rows[0];
  if (!row) return undefined;
  return {
    name: row.name,
    tableSchema: row.tableSchema,
    indisvalid: Boolean(row.indisvalid),
    indisready: Boolean(row.indisready),
    indexDef: row.indexDef,
  };
}

function isUsableIndex(row: IndexRow): boolean {
  return row.indisvalid && row.indisready;
}

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

async function dropInvalidIndexIfPresent(client: PostgresClient, target: QualifiedIndexTarget): Promise<void> {
  const existing = await findIndex(client, target);
  if (!existing || isUsableIndex(existing)) return;
  const qualifiedName = `${quoteIdentifier(existing.tableSchema)}.${quoteIdentifier(existing.name)}`;
  await client.unsafe(`DROP INDEX CONCURRENTLY IF EXISTS ${qualifiedName}`);
}

async function validateIndexes(
  client: PostgresClient,
  fileName: string,
  targets: IndexDefinition[],
): Promise<string[]> {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const target of targets) {
    const key = indexKey(target);
    if (seen.has(key)) continue;
    seen.add(key);

    const qualified = requireQualifiedTable(target, fileName);
    const row = await findIndex(client, qualified);
    if (!row) {
      problems.push(
        `index "${target.name}" is missing on table "${target.table.schema}.${target.table.name}" after migration ` +
          `(file "${fileName}" not recorded)`,
      );
    } else if (!isUsableIndex(row)) {
      problems.push(
        `index "${target.name}" is invalid (indisvalid=${row.indisvalid}, indisready=${row.indisready}) ` +
          `(file "${fileName}" not recorded)`,
      );
    }
  }
  return problems;
}

async function assertPreexistingDefinitions(
  client: PostgresClient,
  fileName: string,
  targets: Array<{ definition: IndexDefinition; qualified: QualifiedIndexTarget }>,
  preexisting: Map<string, IndexRow | undefined>,
): Promise<void> {
  for (const target of targets) {
    const key = indexKey(target.definition);
    const earlier = preexisting.get(key);
    if (!earlier || !isUsableIndex(earlier)) continue;
    // CREATE INDEX IF NOT EXISTS silently skips an existing index, and an
    // explicit replacement DROP would remove it before the post-run check.
    // Compare first so a mismatch leaves every object untouched.
    const expected = await expectedIndexDef(client, target.definition, target.qualified);
    const actual = findIndexDefTail(earlier.indexDef);
    if (!actual || !sameIndexDefinition(expected, actual)) {
      throw new Error(
        `index "${target.definition.name}" on table "${target.qualified.table.schema}.${target.qualified.table.name}" already exists with a ` +
          `different definition (expected "${expected.tail}"${expected.unique ? " UNIQUE" : " (not unique)"}, ` +
          `actual "${earlier.indexDef}"); file "${fileName}" was not recorded before any forward DDL`,
      );
    }
  }
}

function indexKey(target: IndexTarget): string {
  return `${target.name}\u0000${target.table.schema}\u0000${target.table.name}`;
}

type NameOccupantRow = {
  relkind: string;
  occupantSchema: string | null;
  occupantTable: string | null;
};

const RELKIND_LABELS: Record<string, string> = {
  i: "index",
  I: "partitioned index",
  r: "table",
  p: "partitioned table",
  v: "view",
  m: "materialized view",
  S: "sequence",
  f: "foreign table",
  c: "composite type",
  t: "toast table",
};

/**
 * Index and table names share one per-schema namespace, and
 * `CREATE INDEX ... IF NOT EXISTS` is a no-op when any relation already holds
 * that name — including an index on a different table. The post-run validity
 * check cannot see that no-op until the rest of the file (for example a
 * replacement `DROP`) has already run, so refuse the name up front.
 */
async function assertIndexNamesAvailable(
  client: PostgresClient,
  fileName: string,
  targets: QualifiedIndexTarget[],
): Promise<void> {
  const seen = new Set<string>();
  for (const target of targets) {
    const key = indexKey(target);
    if (seen.has(key)) continue;
    seen.add(key);

    const rows = await client.unsafe<NameOccupantRow[]>(
      `SELECT oc.relkind AS "relkind",
              tn.nspname AS "occupantSchema",
              tc.relname AS "occupantTable"
       FROM pg_class oc
       JOIN pg_namespace n ON n.oid = oc.relnamespace
       LEFT JOIN pg_index oi ON oi.indexrelid = oc.oid
       LEFT JOIN pg_class tc ON tc.oid = oi.indrelid
       LEFT JOIN pg_namespace tn ON tn.oid = tc.relnamespace
       WHERE n.nspname = $1 AND oc.relname = $2
         AND (tc.relname IS DISTINCT FROM $3 OR tn.nspname IS DISTINCT FROM $1)`,
      [target.table.schema, target.name, target.table.name],
    );
    const occupant = rows[0];
    if (!occupant) continue;

    const label = RELKIND_LABELS[occupant.relkind] ?? "relation";
    const occupantDetail = occupant.occupantTable
      ? `${label} "${occupant.occupantSchema}.${occupant.occupantTable}"`
      : `${label} (relkind "${occupant.relkind}")`;
    throw new Error(
      `index name "${target.name}" is already occupied in schema "${target.table.schema}" by ${occupantDetail}; ` +
        `PostgreSQL would skip the CREATE on "${target.table.schema}.${target.table.name}", so file "${fileName}" ` +
        `was not recorded before any forward DDL`,
    );
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function applyConcurrentIndexFile(client: PostgresClient, fileName: string, sql: string): Promise<void> {
  const migration = parseConcurrentIndexMigration(fileName, sql);
  const steps = migration.statements.map((statement) => ({
    sql: statement,
    target: parseIndexDefinition(statement),
  }));
  const targets: Array<{ definition: IndexDefinition; qualified: QualifiedIndexTarget }> = steps.flatMap((step) =>
    step.target ? [{ definition: step.target, qualified: requireQualifiedTable(step.target, fileName) }] : [],
  );
  const preexisting = new Map<string, IndexRow | undefined>();
  for (const target of targets) {
    const key = indexKey(target.definition);
    if (preexisting.has(key)) continue;
    try {
      preexisting.set(key, await findIndex(client, target.qualified));
    } catch (error) {
      throw new Error(`Concurrent index migration "${fileName}" failed: ${errorMessage(error)}`, { cause: error });
    }
  }
  try {
    await assertIndexNamesAvailable(
      client,
      fileName,
      targets.map((target) => target.qualified),
    );
    await assertPreexistingDefinitions(client, fileName, targets, preexisting);
  } catch (error) {
    throw new Error(`Concurrent index migration "${fileName}" failed: ${errorMessage(error)}`, { cause: error });
  }

  for (let attempt = 1; attempt <= MAX_INDEX_ATTEMPTS; attempt += 1) {
    for (const step of steps) {
      try {
        if (step.target) {
          await dropInvalidIndexIfPresent(client, requireQualifiedTable(step.target, fileName));
        }
        await client.unsafe(step.sql);
      } catch (error) {
        throw new Error(`Concurrent index migration "${fileName}" failed: ${errorMessage(error)}`, { cause: error });
      }
    }

    let problems: string[];
    try {
      problems = await validateIndexes(
        client,
        fileName,
        targets.map((target) => target.definition),
      );
    } catch (error) {
      throw new Error(`Concurrent index migration "${fileName}" failed: ${errorMessage(error)}`, { cause: error });
    }

    if (problems.length === 0) return;
    if (attempt === MAX_INDEX_ATTEMPTS) {
      throw new Error(
        `Concurrent index migration "${fileName}" did not produce valid indexes after ${MAX_INDEX_ATTEMPTS} attempts: ` +
          problems.join("; "),
      );
    }
  }
}

export async function runConcurrentIndexMigrations(
  databaseUrl: string,
  options: ConcurrentIndexMigrationOptions = {},
): Promise<ConcurrentIndexMigrationSummary> {
  const directory = options.directory ?? resolveConcurrentIndexesFolder();
  const files = listMigrationFiles(directory);

  return withAdvisoryLock(databaseUrl, options, async (client) => {
    await ensureLedger(client);
    const appliedNames = await fetchAppliedNames(client);
    const applied: string[] = [];
    let skipped = 0;

    for (const fileName of files) {
      if (appliedNames.has(fileName)) {
        skipped += 1;
        continue;
      }

      const sql = readFileSync(join(directory, fileName), "utf-8");
      await applyConcurrentIndexFile(client, fileName, sql);
      await client.unsafe(`INSERT INTO ${LEDGER_TABLE} (name) VALUES ($1)`, [fileName]);
      applied.push(fileName);
    }

    return { applied, skipped };
  });
}

export async function rollbackConcurrentIndexMigration(
  databaseUrl: string,
  name: string,
  options: ConcurrentIndexMigrationOptions = {},
): Promise<void> {
  const directory = options.directory ?? resolveConcurrentIndexesFolder();
  const files = listMigrationFiles(directory);
  const fileName = resolveFileName(files, name);
  if (!fileName) {
    throw new Error(`Unknown concurrent index migration "${name}" in ${directory}`);
  }

  const sql = readFileSync(join(directory, fileName), "utf-8");
  const migration = parseConcurrentIndexMigration(fileName, sql);
  if (!migration.hasRollbackSection) {
    throw new Error(`Concurrent index migration "${fileName}" has no "-- rollback" section`);
  }
  if (migration.rollbackStatements.length === 0) {
    throw new Error(`Concurrent index migration "${fileName}" has no rollback statements`);
  }
  for (const statement of migration.statements) {
    const target = parseIndexDefinition(statement);
    if (target) requireQualifiedTable(target, fileName);
  }

  await withAdvisoryLock(databaseUrl, options, async (client) => {
    await ensureLedger(client);
    const rows = await client.unsafe<Array<{ name: string }>>(`SELECT name FROM ${LEDGER_TABLE} WHERE name = $1`, [
      fileName,
    ]);
    if (rows.length === 0) {
      throw new Error(`Concurrent index migration "${fileName}" is not applied`);
    }

    for (const statement of migration.rollbackStatements) {
      try {
        await client.unsafe(statement);
      } catch (error) {
        throw new Error(`Rollback of concurrent index migration "${fileName}" failed: ${errorMessage(error)}`, {
          cause: error,
        });
      }
    }

    await client.unsafe(`DELETE FROM ${LEDGER_TABLE} WHERE name = $1`, [fileName]);
  });
}

function resolveFileName(files: string[], requested: string): string | undefined {
  if (files.includes(requested)) return requested;
  const withExtension = `${requested}.sql`;
  return files.includes(withExtension) ? withExtension : undefined;
}
