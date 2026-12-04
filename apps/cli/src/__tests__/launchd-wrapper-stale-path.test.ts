import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { channelConfig } from "../core/channel.js";
import { renderLaunchdWrapper, renderPlist } from "../core/service-install.js";

/**
 * #1949 — the macOS launchd wrapper used to exec one baked absolute CLI path
 * forever.
 *
 * The plist keeps `KeepAlive { SuccessfulExit: false }`, so launchd respawns
 * the wrapper on every NON-zero exit and macOS has no equivalent of systemd
 * `StartLimitIntervalSec` / `StartLimitBurst` to stop a crash storm. When the
 * baked path disappeared (an `nvm uninstall`, a node relocation, a removed
 * global prefix) the wrapper exited 127 and launchd respawned it every
 * `ThrottleInterval` — forever.
 *
 * The wrapper therefore re-resolves the CLI by its channel bin name when the
 * baked path is gone, and — when even that fails — exits 0, the one status
 * `SuccessfulExit: false` does not respawn on, after explaining itself on
 * stderr.
 */

function writeExecutable(path: string, body: string): string {
  writeFileSync(path, body, { mode: 0o755 });
  chmodSync(path, 0o755);
  return path;
}

/** A PATH with nothing on it that could answer `command -v <binName>`. */
function emptyBinDir(dir: string): string {
  const binDir = join(dir, "empty-bin");
  mkdirSync(binDir, { recursive: true });
  return binDir;
}

describe("renderLaunchdWrapper — a stale baked CLI path must not crash-loop", () => {
  it.skipIf(process.platform === "win32")(
    "exits 0 instead of 127 when the baked CLI is gone and nothing is on PATH",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "first-tree-launchd-stale-"));
      const wrapperPath = join(dir, "First Tree");
      try {
        writeFileSync(
          wrapperPath,
          renderLaunchdWrapper({ kind: "bin", program: join(dir, "gone", channelConfig.binName) }),
          { mode: 0o755 },
        );
        const result = spawnSync("/bin/sh", [wrapperPath], {
          env: { ...process.env, PATH: emptyBinDir(dir) },
          encoding: "utf8",
        });

        // 127 (command not found) is what launchd respawns forever.
        expect(result.status).toBe(0);
        // The operator has to learn WHY the service stopped.
        expect(result.stderr).toContain(channelConfig.binName);
        expect(result.stderr).toContain("daemon ensure-service");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === "win32")(
    "re-resolves the CLI by name through the service PATH when the baked path is gone",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "first-tree-launchd-fallback-"));
      const binDir = join(dir, "bin");
      const markerPath = join(dir, "invocations");
      const wrapperPath = join(dir, "First Tree");
      try {
        mkdirSync(binDir, { recursive: true });
        writeExecutable(
          join(binDir, channelConfig.binName),
          `#!/bin/sh
echo "fallback:$*" >> "$FIRST_TREE_TEST_MARKER"
`,
        );
        writeFileSync(
          wrapperPath,
          renderLaunchdWrapper({ kind: "bin", program: join(dir, "gone", channelConfig.binName) }),
          { mode: 0o755 },
        );
        const result = spawnSync("/bin/sh", [wrapperPath], {
          env: { ...process.env, PATH: binDir, FIRST_TREE_TEST_MARKER: markerPath },
          encoding: "utf8",
        });

        expect(result.status).toBe(0);
        expect(readFileSync(markerPath, "utf8")).toBe("fallback:daemon start --no-interactive\n");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === "win32")("still prefers the baked path while it exists", () => {
    const dir = mkdtempSync(join(tmpdir(), "first-tree-launchd-fastpath-"));
    const binDir = join(dir, "bin");
    const markerPath = join(dir, "invocations");
    const wrapperPath = join(dir, "First Tree");
    try {
      mkdirSync(binDir, { recursive: true });
      writeExecutable(
        join(binDir, channelConfig.binName),
        `#!/bin/sh
echo "fallback:$*" >> "$FIRST_TREE_TEST_MARKER"
`,
      );
      const baked = writeExecutable(
        join(dir, "baked-cli"),
        `#!/bin/sh
echo "baked:$*" >> "$FIRST_TREE_TEST_MARKER"
`,
      );
      writeFileSync(wrapperPath, renderLaunchdWrapper({ kind: "bin", program: baked }), { mode: 0o755 });
      const result = spawnSync("/bin/sh", [wrapperPath], {
        env: { ...process.env, PATH: binDir, FIRST_TREE_TEST_MARKER: markerPath },
        encoding: "utf8",
      });

      expect(result.status).toBe(0);
      expect(readFileSync(markerPath, "utf8")).toBe("baked:daemon start --no-interactive\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")(
    "falls back when the baked node script is gone even though the interpreter is not",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "first-tree-launchd-nodescript-"));
      const binDir = join(dir, "bin");
      const markerPath = join(dir, "invocations");
      const wrapperPath = join(dir, "First Tree");
      try {
        mkdirSync(binDir, { recursive: true });
        writeExecutable(
          join(binDir, channelConfig.binName),
          `#!/bin/sh
echo "fallback:$*" >> "$FIRST_TREE_TEST_MARKER"
`,
        );
        const interpreter = writeExecutable(join(dir, "node"), `#!/bin/sh\nexit 0\n`);
        writeFileSync(
          wrapperPath,
          renderLaunchdWrapper({ kind: "node", program: interpreter, args: [join(dir, "gone", "cli.mjs")] }),
          { mode: 0o755 },
        );
        const result = spawnSync("/bin/sh", [wrapperPath], {
          env: { ...process.env, PATH: binDir, FIRST_TREE_TEST_MARKER: markerPath },
          encoding: "utf8",
        });

        expect(result.status).toBe(0);
        expect(readFileSync(markerPath, "utf8")).toBe("fallback:daemon start --no-interactive\n");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === "win32")("falls back when the baked path is a directory rather than a CLI", () => {
    // `[ -x ]` is true for a directory too, so a removed CLI whose name was
    // reused by a directory used to take the fast path and exec it: 126, not
    // 127 -- and KeepAlive respawns on both.
    const dir = mkdtempSync(join(tmpdir(), "first-tree-launchd-dirpath-"));
    const binDir = join(dir, "bin");
    const markerPath = join(dir, "invocations");
    const wrapperPath = join(dir, "First Tree");
    const bakedDir = join(dir, "baked-cli");
    try {
      mkdirSync(binDir, { recursive: true });
      mkdirSync(bakedDir, { recursive: true });
      writeExecutable(
        join(binDir, channelConfig.binName),
        `#!/bin/sh
echo "fallback:$*" >> "$FIRST_TREE_TEST_MARKER"
`,
      );
      writeFileSync(wrapperPath, renderLaunchdWrapper({ kind: "bin", program: bakedDir }), { mode: 0o755 });
      const result = spawnSync("/bin/sh", [wrapperPath], {
        env: { ...process.env, PATH: binDir, FIRST_TREE_TEST_MARKER: markerPath },
        encoding: "utf8",
      });

      expect(result.status).toBe(0);
      expect(readFileSync(markerPath, "utf8")).toBe("fallback:daemon start --no-interactive\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")(
    "exits 0 instead of 126 when the baked path is a directory and nothing resolves",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "first-tree-launchd-dirpath-empty-"));
      const wrapperPath = join(dir, "First Tree");
      const bakedDir = join(dir, "baked-cli");
      try {
        mkdirSync(bakedDir, { recursive: true });
        writeFileSync(wrapperPath, renderLaunchdWrapper({ kind: "bin", program: bakedDir }), { mode: 0o755 });
        const result = spawnSync("/bin/sh", [wrapperPath], {
          env: { ...process.env, PATH: emptyBinDir(dir) },
          encoding: "utf8",
        });

        // 126 is "found but not executable": launchd respawns on it exactly
        // like 127, so the directory case must reach 0 as well.
        expect(result.status).toBe(0);
        expect(result.stderr).toContain(channelConfig.binName);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it("pairs the wrapper exit status with the plist KeepAlive policy", () => {
    // The plist respawns on every non-zero exit, so the wrapper must reach 0
    // for launchd to stop instead of looping. Both halves are asserted here
    // so a future change to either one cannot silently break the pairing.
    const plist = renderPlist(join("/tmp", "wrapper"), "/usr/local/bin:/usr/bin:/bin");
    expect(plist).toContain("<key>SuccessfulExit</key>");
    expect(plist).toMatch(/<key>SuccessfulExit<\/key>\s*<false\/>/);
  });
});
