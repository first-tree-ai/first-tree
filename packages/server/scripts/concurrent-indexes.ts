/**
 * Operator entry point for the non-transactional concurrent index migration
 * lane. Never invoked by server boot.
 *
 * Usage:
 *   DATABASE_URL=... pnpm --filter @first-tree/server db:concurrent-indexes
 *   pnpm --filter @first-tree/server db:concurrent-indexes apply --database-url postgres://...
 *   pnpm --filter @first-tree/server db:concurrent-indexes rollback <file-name> --database-url postgres://...
 */

import { rollbackConcurrentIndexMigration, runConcurrentIndexMigrations } from "../src/db/concurrent-indexes.js";

type ParsedArgs =
  | { command: "apply"; databaseUrl?: string }
  | { command: "rollback"; name: string; databaseUrl?: string };

function parseArgs(argv: readonly string[]): ParsedArgs {
  let databaseUrl: string | undefined;
  const positional: string[] = [];

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";
    if (arg === "--") {
      continue;
    }
    if (arg === "--database-url") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error("--database-url requires a value");
      }
      databaseUrl = value;
      index += 1;
    } else if (arg.startsWith("--database-url=")) {
      databaseUrl = arg.slice("--database-url=".length);
      if (databaseUrl.length === 0) {
        throw new Error("--database-url requires a value");
      }
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positional.push(arg);
    }
  }

  const command = positional[0] ?? "apply";
  if (command === "apply") {
    if (positional.length > 1) {
      throw new Error("apply takes no arguments");
    }
    return { command: "apply", ...(databaseUrl ? { databaseUrl } : {}) };
  }
  if (command === "rollback") {
    const name = positional[1];
    if (!name || positional.length !== 2) {
      throw new Error("usage: rollback <file-name> [--database-url <url>]");
    }
    return { command: "rollback", name, ...(databaseUrl ? { databaseUrl } : {}) };
  }
  throw new Error(`Unknown command "${command}". Use apply (default) or rollback <file-name>.`);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const databaseUrl = args.databaseUrl ?? process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required (or pass --database-url)");
  }

  if (args.command === "rollback") {
    await rollbackConcurrentIndexMigration(databaseUrl, args.name);
    console.log(`Rolled back concurrent index migration "${args.name}".`);
    return;
  }

  const summary = await runConcurrentIndexMigrations(databaseUrl);
  console.log(`Concurrent index migrations applied: ${summary.applied.length}`);
  for (const name of summary.applied) {
    console.log(`  applied: ${name}`);
  }
  console.log(`  skipped: ${summary.skipped}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
