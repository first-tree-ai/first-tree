import { mkdirSync, mkdtempSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fixedTime = new Date("2025-01-01T00:00:00.000Z");

describe("loadCredentials cache identity", () => {
  let testHome: string;
  let originalHome: string | undefined;

  beforeEach(() => {
    testHome = mkdtempSync(join(tmpdir(), "ft-credentials-identity-"));
    mkdirSync(join(testHome, "config"), { recursive: true });
    originalHome = process.env.FIRST_TREE_HOME;
    process.env.FIRST_TREE_HOME = testHome;
    vi.resetModules();
  });

  afterEach(() => {
    if (originalHome === undefined) delete process.env.FIRST_TREE_HOME;
    else process.env.FIRST_TREE_HOME = originalHome;
    rmSync(testHome, { recursive: true, force: true });
  });

  it("re-reads after an atomic same-size replacement that restores mtime (PERF-042)", async () => {
    const credentialsPath = join(testHome, "config", "credentials.json");
    const credentials = (accessToken: string) =>
      JSON.stringify({ accessToken, refreshToken: "refresh-token", serverUrl: "http://first-tree.test" });

    writeFileSync(credentialsPath, credentials("access-token-A"));
    utimesSync(credentialsPath, fixedTime, fixedTime);

    const { loadCredentials } = await import("../core/bootstrap.js");
    expect(loadCredentials()?.accessToken).toBe("access-token-A");
    const before = statSync(credentialsPath, { bigint: true });

    const replacementPath = `${credentialsPath}.replacement`;
    writeFileSync(replacementPath, credentials("access-token-B"));
    renameSync(replacementPath, credentialsPath);
    utimesSync(credentialsPath, fixedTime, fixedTime);
    const after = statSync(credentialsPath, { bigint: true });

    expect(after.size).toBe(before.size);
    expect(after.mtimeNs).toBe(before.mtimeNs);
    if (process.platform !== "win32") expect(after.ino).not.toBe(before.ino);
    expect(loadCredentials()?.accessToken).toBe("access-token-B");
  });
});
