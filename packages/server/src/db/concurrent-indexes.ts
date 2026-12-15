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
  String.raw`^\s*CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(${IDENTIFIER_PATTERN})\s+ON\s+(?:ONLY\s+)?(?:(${IDENTIFIER_PATTERN})\s*\.\s*)?(?:${IDENTIFIER_PATTERN})`,
  "i",
);

type PostgresClient = ReturnType<typeof postgres>;
type IndexTarget = { schema?: string; name: string; table: { schema?: string; name: string } };
type IndexRow = { name: string; tableSchema: string; indisvalid: boolean; indisready: boolean };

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

function parseCreateIndexTarget(statement: string): IndexTarget | undefined {
  const match = CREATE_INDEX_PATTERN.exec(stripSqlComments(statement));
  if (!match) return undefined;
  const nameToken = match[1];
  const tableSchemaToken = match[2];
  if (!nameToken || !match[0]) return undefined;
  const onIndex = match[0].toLowerCase().lastIndexOf(" on ");
  const tableText = match[0].slice(Math.max(0, onIndex + 4));
  const tableMatch = new RegExp(
    String.raw`^\s*(?:ONLY\s+)?(?:(${IDENTIFIER_PATTERN})\s*\.\s*)?(${IDENTIFIER_PATTERN})`,
    "i",
  ).exec(tableText);
  if (!tableMatch) return undefined;
  return {
    name: decodeIdentifier(nameToken),
    ...(tableSchemaToken ? { schema: decodeIdentifier(tableSchemaToken) } : {}),
    table: {
      name: decodeIdentifier(tableMatch[2] ?? ""),
      ...(tableMatch[1] ? { schema: decodeIdentifier(tableMatch[1]) } : {}),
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

async function resolveTableSchema(client: PostgresClient, target: IndexTarget["table"]): Promise<string> {
  if (target.schema) {
    const rows = await client.unsafe<Array<{ schema: string }>>(
      `SELECT n.nspname AS schema
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relname = $1 AND n.nspname = $2`,
      [target.name, target.schema],
    );
    if (rows.length === 0) {
      throw new Error(`table "${target.schema}.${target.name}" does not exist`);
    }
    return target.schema;
  }

  const rows = await client.unsafe<Array<{ schema: string }>>(
    `SELECT n.nspname AS schema
     FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relname = $1 AND n.nspname <> 'pg_catalog' AND n.nspname NOT LIKE 'pg_toast%'
     ORDER BY n.nspname`,
    [target.name],
  );
  const schemas = rows.map((row) => row.schema);
  if (schemas.length === 0) {
    throw new Error(`table "${target.name}" does not exist`);
  }
  if (schemas.length > 1) {
    throw new Error(
      `table "${target.name}" exists in multiple schemas (${schemas.join(", ")}); ` +
        "qualify the table name in the migration file",
    );
  }
  return schemas[0] ?? "";
}

async function findIndex(client: PostgresClient, target: IndexTarget): Promise<IndexRow | undefined> {
  const tableSchema = await resolveTableSchema(client, target.table);
  const rows = await client.unsafe<IndexRow[]>(
    `SELECT ic.relname AS name, tn.nspname AS "tableSchema", i.indisvalid, i.indisready
     FROM pg_index i
     JOIN pg_class tc ON tc.oid = i.indrelid
     JOIN pg_namespace tn ON tn.oid = tc.relnamespace
     JOIN pg_class ic ON ic.oid = i.indexrelid
     WHERE tc.relname = $1 AND tn.nspname = $2 AND ic.relname = $3`,
    [target.table.name, tableSchema, target.name],
  );
  const row = rows[0];
  if (!row) return undefined;
  return {
    name: row.name,
    tableSchema: row.tableSchema,
    indisvalid: Boolean(row.indisvalid),
    indisready: Boolean(row.indisready),
  };
}

function isUsableIndex(row: IndexRow): boolean {
  return row.indisvalid && row.indisready;
}

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

async function dropInvalidIndexIfPresent(client: PostgresClient, target: IndexTarget): Promise<void> {
  const existing = await findIndex(client, target);
  if (!existing || isUsableIndex(existing)) return;
  const qualifiedName = `${quoteIdentifier(existing.tableSchema)}.${quoteIdentifier(existing.name)}`;
  await client.unsafe(`DROP INDEX CONCURRENTLY IF EXISTS ${qualifiedName}`);
}

async function validateIndexes(client: PostgresClient, targets: IndexTarget[]): Promise<string[]> {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const target of targets) {
    const key = `${target.schema ?? ""}\u0000${target.name}\u0000${target.table.schema ?? ""}\u0000${target.table.name}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const row = await findIndex(client, target);
    if (!row) {
      problems.push(
        `index "${target.name}" is missing on table "${target.table.schema ? `${target.table.schema}.` : ""}${target.table.name}" after migration`,
      );
    } else if (!isUsableIndex(row)) {
      problems.push(`index "${target.name}" is invalid (indisvalid=${row.indisvalid}, indisready=${row.indisready})`);
    }
  }
  return problems;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function applyConcurrentIndexFile(client: PostgresClient, fileName: string, sql: string): Promise<void> {
  const migration = parseConcurrentIndexMigration(fileName, sql);
  const steps = migration.statements.map((statement) => ({
    sql: statement,
    target: parseCreateIndexTarget(statement),
  }));
  const targets = steps.flatMap((step) => (step.target ? [step.target] : []));

  for (let attempt = 1; attempt <= MAX_INDEX_ATTEMPTS; attempt += 1) {
    for (const step of steps) {
      try {
        if (step.target) {
          await dropInvalidIndexIfPresent(client, step.target);
        }
        await client.unsafe(step.sql);
      } catch (error) {
        throw new Error(`Concurrent index migration "${fileName}" failed: ${errorMessage(error)}`, { cause: error });
      }
    }

    let problems: string[];
    try {
      problems = await validateIndexes(client, targets);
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
