import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../../../..");
const ZERO_UUID = "00000000-0000-0000-0000-000000000000";
const SQL_NAME = "0000_crlf_probe.sql";
const SNAPSHOT_NAME = "meta/0000_snapshot.json";
const LF_SQL = "CREATE TABLE crlf_probe (id integer PRIMARY KEY);\n";
const LF_SNAPSHOT = `${JSON.stringify(
  { id: "11111111-1111-4111-8111-111111111111", prevId: ZERO_UUID, version: "7" },
  null,
  2,
)}\n`;

const tempRoots: string[] = [];

afterEach(() => {
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function sha256(text: string) {
  return createHash("sha256").update(text).digest("hex");
}

function createRepo() {
  const root = mkdtempSync(join(tmpdir(), "first-tree-migration-crlf-"));
  tempRoots.push(root);
  mkdirSync(join(root, "scripts"), { recursive: true });
  for (const file of ["check-migrations.mjs", "sync-migration-head.mjs", "migration-artifact-hash.mjs"]) {
    cpSync(join(REPO_ROOT, "scripts", file), join(root, "scripts", file));
  }

  const drizzleDir = join(root, "packages/server/drizzle");
  mkdirSync(join(drizzleDir, "meta"), { recursive: true });
  writeFileSync(join(drizzleDir, SQL_NAME), LF_SQL);
  writeFileSync(join(drizzleDir, SNAPSHOT_NAME), LF_SNAPSHOT);
  writeFileSync(
    join(drizzleDir, "meta/_journal.json"),
    `${JSON.stringify(
      {
        version: "7",
        dialect: "postgresql",
        entries: [{ idx: 0, version: "7", when: 0, tag: "0000_crlf_probe", breakpoints: true }],
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(join(drizzleDir, "LATEST"), "0000_crlf_probe\n");
  const manifest = `${JSON.stringify({ [SQL_NAME]: sha256(LF_SQL), [SNAPSHOT_NAME]: sha256(LF_SNAPSHOT) }, null, 2)}\n`;
  writeFileSync(join(drizzleDir, "artifact-hashes.json"), manifest);
  return { root, drizzleDir, manifest };
}

function materializeCrlf(path: string) {
  writeFileSync(path, readFileSync(path, "utf8").replace(/\n/g, "\r\n"));
}

function runScript(root: string, script: string) {
  const result = spawnSync(process.execPath, [join(root, "scripts", script)], { cwd: root, encoding: "utf8" });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

describe("migration artifact hashing across line endings", () => {
  it("accepts CRLF-materialized artifacts against an LF manifest", () => {
    const { root, drizzleDir, manifest } = createRepo();

    const baseline = runScript(root, "check-migrations.mjs");
    expect(baseline.status).toBe(0);
    expect(baseline.output).toContain("Migration check OK.");

    materializeCrlf(join(drizzleDir, SQL_NAME));
    materializeCrlf(join(drizzleDir, SNAPSHOT_NAME));
    expect(readFileSync(join(drizzleDir, SQL_NAME), "utf8")).toContain("\r\n");
    expect(readFileSync(join(drizzleDir, SNAPSHOT_NAME), "utf8")).toContain("\r\n");

    const check = runScript(root, "check-migrations.mjs");
    expect(check.status).toBe(0);
    expect(check.output).toContain("Migration check OK.");

    const sync = runScript(root, "sync-migration-head.mjs");
    expect(sync.status).toBe(0);
    expect(sync.output).toContain("0 historical changes rejected");
    expect(readFileSync(join(drizzleDir, "artifact-hashes.json"), "utf8")).toBe(manifest);
  });

  it("still rejects a genuinely tampered artifact", () => {
    const { root, drizzleDir } = createRepo();
    materializeCrlf(join(drizzleDir, SQL_NAME));
    writeFileSync(
      join(drizzleDir, SQL_NAME),
      `${readFileSync(join(drizzleDir, SQL_NAME), "utf8")}DROP TABLE crlf_probe;\r\n`,
    );

    const check = runScript(root, "check-migrations.mjs");
    expect(check.status).toBe(1);
    expect(check.output).toContain(`${SQL_NAME} hash is`);

    const sync = runScript(root, "sync-migration-head.mjs");
    expect(sync.status).toBe(1);
    expect(sync.output).toContain("refusing to rewrite historical hash");
  });
});
