#!/usr/bin/env node
// Sync migration artifacts after `drizzle-kit generate`:
//   - packages/server/drizzle/LATEST with the last entry in _journal.json
//   - packages/server/drizzle/artifact-hashes.json with every generated .sql
//     and snapshot SHA-256, preserving all previously recorded hashes
//
// Called automatically from `pnpm --filter @first-tree/server db:generate` so
// every freshly generated migration also bumps the LATEST sentinel. The
// sentinel is the merge-time anchor: every migration PR rewrites the same
// single line, which forces git to report a modify/modify conflict if two
// PRs try to land migrations against the same base. See
// scripts/check-migrations.mjs for the CI-side validation.

import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const drizzleDir = resolve(repoRoot, "packages/server/drizzle");
const metaDir = resolve(drizzleDir, "meta");
const journalPath = resolve(repoRoot, "packages/server/drizzle/meta/_journal.json");
const latestPath = resolve(repoRoot, "packages/server/drizzle/LATEST");
const hashesPath = resolve(drizzleDir, "artifact-hashes.json");

const journal = JSON.parse(readFileSync(journalPath, "utf8"));
const lastEntry = journal.entries?.at(-1);
if (!lastEntry?.tag) {
  // Reachable in practice only if `drizzle-kit generate` produced nothing
  // (the prior step in `db:generate`). Surface that instead of a generic
  // "no entries" error.
  console.error("sync-migration-head: _journal.json has no entries — did `drizzle-kit generate` produce a migration?");
  process.exit(1);
}

writeFileSync(latestPath, `${lastEntry.tag}\n`);
console.log(`sync-migration-head: LATEST -> ${lastEntry.tag}`);

const hashes = JSON.parse(readFileSync(hashesPath, "utf8"));
const sha256 = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
const artifactPaths = [
  ...readdirSync(drizzleDir)
    .filter((name) => name.endsWith(".sql"))
    .map((name) => [name, resolve(drizzleDir, name)]),
  ...readdirSync(metaDir)
    .filter((name) => /^\d{4}_snapshot\.json$/.test(name))
    .map((name) => [`meta/${name}`, resolve(metaDir, name)]),
];

let added = 0;
let changed = 0;
for (const [name, path] of artifactPaths) {
  const hash = sha256(path);
  if (!(name in hashes)) {
    hashes[name] = hash;
    added += 1;
  } else if (hashes[name] !== hash) {
    changed += 1;
    console.error(`sync-migration-head: refusing to rewrite historical hash for ${name}`);
    process.exit(1);
  }
}
for (const name of Object.keys(hashes)) {
  if (!artifactPaths.some(([artifact]) => artifact === name)) {
    console.error(`sync-migration-head: hash entry ${name} has no matching artifact; refusing to remove history`);
    process.exit(1);
  }
}

writeFileSync(hashesPath, `${JSON.stringify(Object.fromEntries(Object.entries(hashes).sort()), null, 2)}\n`);
console.log(`sync-migration-head: artifact-hashes.json +${added} entries, ${changed} historical changes rejected`);
