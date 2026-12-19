import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { detachedInstallRunnerScript, installGlobalSpec } from "../core/update.js";
import {
  acquireUpdateInstallLock,
  readDetachedInstallRecord,
  UPDATE_INSTALL_LOCK_STALE_MS,
  writeDetachedInstallRecord,
} from "../core/update-state.js";

const originalHome = process.env.FIRST_TREE_HOME;

vi.mock("../core/channel.js", () => ({
  channelConfig: {
    channel: "prod",
    binName: "first-tree",
    aliasName: "ft",
    packageName: "first-tree",
    defaultHome: "/tmp/home",
    defaultServerUrl: "https://cloud.first-tree.ai",
    serviceUnitFile: "first-tree.service",
    launchdLabel: "first-tree",
    launchdPlistFile: "first-tree.plist",
    displayName: "First Tree",
    portable: {
      channelPrefix: "prod",
      publicInstallerPath: "prod/install.sh",
      downloadBaseUrl: "https://download.first-tree.ai/releases/",
    },
  },
}));

const spawnSyncMock = vi.hoisted(() => vi.fn());
const spawnMock = vi.hoisted(() => vi.fn());

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, spawn: spawnMock, spawnSync: spawnSyncMock };
});

vi.mock("@first-tree/client", () => ({
  ERROR_KINDS: { TRANSIENT: "transient", PERMANENT: "permanent" },
  classify: vi.fn(() => ({ kind: "permanent", reasonCode: "classified" })),
  getChildProcessRegistry: () => ({ spawn: vi.fn() }),
}));

/**
 * Tests for the #2394 fix: the daemon self-update runs npm detached from the
 * supervisor kill scope and gates the restart on a state-file completion
 * record. Two layers:
 *
 *  - The runner script is executed for real against a stub npm, proving the
 *    record/log contract (ok record only after npm exits, version parsed,
 *    failure detail captured).
 *  - `installGlobalSpec`'s confirmation gate is driven with fake timers and a
 *    mocked detached spawn, so no real npm or network is touched.
 */
describe("detached npm install (daemon self-update restart safety)", () => {
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "ft-daemon-update-home-"));
    process.env.FIRST_TREE_HOME = home;
    mkdirSync(join(home, "state"), { recursive: true });
    mkdirSync(join(home, "logs"), { recursive: true });
    // The update module's other guards spawn npm probes (engine check, prefix
    // guard); stub them as "engine null / prefix /usr/local / portable null"
    // so the tests reach the detached install path.
    spawnSyncMock.mockImplementation((_command: string, args: string[]) =>
      args.includes("prefix")
        ? { status: 0, stdout: "/usr/local\n", stderr: "" }
        : { status: 0, stdout: "null", stderr: "" },
    );
    // The detached spawn is always mocked here: the gate tests must never
    // launch a real `npm install -g` against the registry. No pid, so the
    // timeout path's process-group kill is a no-op unless a test opts in.
    spawnMock.mockImplementation(() => ({ pid: undefined, unref: () => {} }));
  });

  afterEach(() => {
    if (originalHome === undefined) delete process.env.FIRST_TREE_HOME;
    else process.env.FIRST_TREE_HOME = originalHome;
    rmSync(home, { recursive: true, force: true });
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function realSpawnSync() {
    const actual = await vi.importActual<typeof import("node:child_process")>("node:child_process");
    return actual.spawnSync;
  }

  async function realSpawn() {
    const actual = await vi.importActual<typeof import("node:child_process")>("node:child_process");
    return actual.spawn;
  }

  describe("state-file record (update-state)", () => {
    it("round-trips a completion record and rejects a foreign-spec record", () => {
      writeDetachedInstallRecord(
        {
          spec: "0.6.0",
          pid: 4242,
          startedAt: "2026-12-13T00:00:00.000Z",
          finishedAt: "2026-12-13T00:01:00.000Z",
          ok: true,
          detail: "0.6.0",
        },
        join(home, "state", "daemon-update-install.json"),
      );

      expect(readDetachedInstallRecord("0.6.0", join(home, "state", "daemon-update-install.json"))).toMatchObject({
        spec: "0.6.0",
        ok: true,
        detail: "0.6.0",
      });
      // A record for a different spec must read as "no record yet" so a
      // leftover file from an older attempt can never pass as ours.
      expect(readDetachedInstallRecord("0.7.0", join(home, "state", "daemon-update-install.json"))).toBeNull();
    });

    it("returns null for malformed records instead of crashing the waiter", () => {
      const path = join(home, "state", "daemon-update-install.json");
      writeFileSync(path, "not json at all", "utf8");
      expect(readDetachedInstallRecord("0.6.0", path)).toBeNull();
      writeFileSync(path, JSON.stringify({ ok: true }), "utf8");
      expect(readDetachedInstallRecord("0.6.0", path)).toBeNull();
    });
  });

  describe("runner script (real script, stub npm)", () => {
    it("runs the parent-resolved npm command, tees output, and records the parsed version", async () => {
      const spawnSync = await realSpawnSync();
      const recordPath = join(home, "state", "daemon-update-install.json");
      const logPath = join(home, "logs", "install.log");

      // The runner is executed for real; the "npm" it invokes is the same
      // node binary with an -e stub that prints npm's classic success line.
      // Passing args through JSON.stringify inside the runner is exactly what
      // keeps this newline safe.
      const script = detachedInstallRunnerScript(
        "first-tree",
        "0.6.0",
        process.execPath,
        ["-e", "process.stdout.write('+ first-tree@0.6.0\\n')"],
        logPath,
        recordPath,
        "2026-12-13T00:00:00.000Z",
      );
      const res = spawnSync(process.execPath, ["-e", script], { encoding: "utf8", timeout: 30_000 });

      expect(res.status).toBe(0);
      expect(readDetachedInstallRecord("0.6.0", recordPath)).toMatchObject({
        spec: "0.6.0",
        ok: true,
        detail: "0.6.0",
        pid: expect.any(Number),
      });
      expect(readFileSync(logPath, "utf8")).toContain("+ first-tree@0.6.0");
    });

    it("records a nonzero npm exit as ok=false with the stderr tail", async () => {
      const spawnSync = await realSpawnSync();
      const recordPath = join(home, "state", "daemon-update-install.json");
      const logPath = join(home, "logs", "install.log");

      const script = detachedInstallRunnerScript(
        "first-tree",
        "0.6.0",
        process.execPath,
        ["-e", "process.stderr.write('npm ERR! code EACCES\\nnpm ERR! permission denied\\n'); process.exit(1)"],
        logPath,
        recordPath,
        "2026-12-13T00:00:00.000Z",
      );
      const res = spawnSync(process.execPath, ["-e", script], { encoding: "utf8", timeout: 30_000 });

      expect(res.status).toBe(0);
      const record = readDetachedInstallRecord("0.6.0", recordPath);
      expect(record).toMatchObject({ ok: false });
      expect(record?.detail).toContain("npm exited with code 1");
      expect(record?.detail).toContain("permission denied");
      expect(readFileSync(logPath, "utf8")).toContain("permission denied");
    });
  });

  describe("installGlobalSpec confirmation gate", () => {
    it("spawns a detached runner, then resolves ok once the success record lands", async () => {
      vi.useFakeTimers();
      const recordPath = join(home, "state", "daemon-update-install.json");
      // Write the success record from "the runner" one poll cycle in.
      setTimeout(() => {
        writeDetachedInstallRecord(
          {
            spec: "0.6.0",
            pid: 1234,
            startedAt: "2026-12-13T00:00:00.000Z",
            finishedAt: "2026-12-13T00:00:02.000Z",
            ok: true,
            detail: "0.6.0",
          },
          recordPath,
        );
      }, 4_000);
      const pending = installGlobalSpec("0.6.0", { output: () => {} });
      await vi.advanceTimersByTimeAsync(6_000);
      await expect(pending).resolves.toEqual({ ok: true, mode: "global", installedVersion: "0.6.0" });

      expect(spawnMock).toHaveBeenCalledTimes(1);
      const [command, runnerArgs, runnerOpts] = spawnMock.mock.calls[0];
      expect(command).toBe(process.execPath);
      expect(runnerArgs[0]).toBe("-e");
      expect(runnerArgs[1]).toContain(JSON.stringify(recordPath));
      expect(runnerArgs[1]).toContain("install");
      expect(runnerOpts).toMatchObject({ detached: true, stdio: "ignore" });
    }, 30_000);

    it("pipes a failed install through the error taxonomy", async () => {
      vi.useFakeTimers();
      const recordPath = join(home, "state", "daemon-update-install.json");
      setTimeout(() => {
        writeDetachedInstallRecord(
          {
            spec: "0.6.0",
            pid: 1234,
            startedAt: "2026-12-13T00:00:00.000Z",
            finishedAt: "2026-12-13T00:00:02.000Z",
            ok: false,
            detail: "npm exited with code 1: ENOTEMPTY",
          },
          recordPath,
        );
      }, 4_000);
      const pending = installGlobalSpec("0.6.0", { output: () => {} });
      await vi.advanceTimersByTimeAsync(6_000);
      const result = await pending;
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.reason).toContain("npm install -g (detached) failed");
        expect(result.reason).toContain("ENOTEMPTY");
        // @first-tree/client is mocked in this file, so the taxonomy values
        // here prove the gate delegates to `classify` instead of inventing
        // its own retry policy.
        expect(result.retryable).toBe(false);
        expect(result.reasonCode).toBe("classified");
      }
    }, 30_000);

    it("resolves a timeout failure (retryable) when no record ever lands, and kills the runner group", async () => {
      vi.useFakeTimers();
      const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);
      spawnMock.mockImplementation(() => ({ pid: 4321, unref: () => {} }));
      const pending = installGlobalSpec("0.6.0", { output: () => {} });
      // Drive the fake clock past the full deadline (npm's 5-minute ceiling
      // plus the confirmation grace) in one jump — the poll loop re-checks
      // Date.now() every cycle, so a single large advance terminates it.
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 40_000);
      await expect(pending).resolves.toMatchObject({
        ok: false,
        retryable: true,
        reasonCode: "npm_timeout",
      });
      // The runner is its own process-group leader (`detached`), so the
      // negative pid targets its whole group — a retry must not overlap a
      // still-running first install.
      expect(killSpy).toHaveBeenCalledWith(-4321, "SIGKILL");
    }, 30_000);

    it("joins an in-flight install instead of spawning a second runner (same-process defense)", async () => {
      vi.useFakeTimers();
      const recordPath = join(home, "state", "daemon-update-install.json");
      const { installGlobalSpec } = await import("../core/update.js");
      // The first install completes one poll cycle after both calls start.
      setTimeout(() => {
        writeDetachedInstallRecord(
          {
            spec: "0.6.0",
            pid: 1234,
            startedAt: "2026-12-13T00:00:00.000Z",
            finishedAt: "2026-12-13T00:00:02.000Z",
            ok: true,
            detail: "0.6.0",
          },
          recordPath,
        );
      }, 4_000);
      const first = installGlobalSpec("0.6.0", { output: () => {} });
      const second = installGlobalSpec("0.6.0", { output: () => {} });
      await vi.advanceTimersByTimeAsync(6_000);
      await expect(first).resolves.toEqual({ ok: true, mode: "global", installedVersion: "0.6.0" });
      await expect(second).resolves.toEqual({ ok: true, mode: "global", installedVersion: "0.6.0" });
      // Two calls, one detached runner — a second `npm install -g` against
      // the same global prefix is exactly the concurrent-reify hazard.
      expect(spawnMock).toHaveBeenCalledTimes(1);
      // The slot cleared, so a later call starts a fresh install.
      spawnMock.mockClear();
      const third = installGlobalSpec("0.6.0", { output: () => {} });
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 40_000);
      await expect(third).resolves.toMatchObject({ ok: false, reasonCode: "npm_timeout" });
      expect(spawnMock).toHaveBeenCalledTimes(1);
    }, 30_000);

    it("refuses to install while another live process holds the npm-install lock", async () => {
      const lockPath = join(home, "state", "npm-install.lock");
      // Simulate the daemon's detached install holding the lock from another
      // process — a PID that reports alive (our own PID probes alive in this
      // process, which is exactly what a cross-process holder looks like).
      writeFileSync(
        lockPath,
        `${JSON.stringify({ pid: process.pid, acquiredAt: new Date().toISOString() })}\n`,
        "utf8",
      );
      const { installGlobalSpec } = await import("../core/update.js");
      // timeoutMs 0 → no waiting behind the live holder; the install fails
      // fast with the operator-facing reason.
      await expect(installGlobalSpec("0.6.0", { output: () => {}, lockTimeoutMs: 0 })).resolves.toMatchObject({
        ok: false,
        retryable: true,
        reasonCode: "npm_install_in_progress",
        reason: expect.stringContaining("Another first-tree process is running an npm install"),
      });
      expect(spawnMock).not.toHaveBeenCalled();
      // The refused call must not have removed the holder's lock.
      expect(existsSync(lockPath)).toBe(true);
    }, 30_000);

    it("takes over a stale lock whose holder pid is dead and proceeds with the install", async () => {
      vi.useFakeTimers();
      const lockPath = join(home, "state", "npm-install.lock");
      const recordPath = join(home, "state", "daemon-update-install.json");
      // PID 2^22-1 is far above any realistic PID ceiling; process.kill
      // probes it as ESRCH (dead) on macOS and Linux alike.
      const deadPid = 4_194_303;
      writeFileSync(lockPath, `${JSON.stringify({ pid: deadPid, acquiredAt: "2026-12-12T00:00:00.000Z" })}\n`, "utf8");
      setTimeout(() => {
        writeDetachedInstallRecord(
          {
            spec: "0.6.0",
            pid: 1234,
            startedAt: "2026-12-13T00:00:00.000Z",
            finishedAt: "2026-12-13T00:00:02.000Z",
            ok: true,
            detail: "0.6.0",
          },
          recordPath,
        );
      }, 4_000);
      const { installGlobalSpec } = await import("../core/update.js");
      const pending = installGlobalSpec("0.6.0", { output: () => {} });
      await vi.advanceTimersByTimeAsync(6_000);
      await expect(pending).resolves.toEqual({ ok: true, mode: "global", installedVersion: "0.6.0" });
      expect(spawnMock).toHaveBeenCalledTimes(1);
      // The taken-over lock is released after the install.
      expect(existsSync(lockPath)).toBe(false);
    }, 30_000);

    it("elects exactly one winner when two processes race to take over the same dead holder's lock", async () => {
      // Real two-process test: both racers are tsx child processes that run
      // acquireUpdateInstallLock against the same dead-holder lock and
      // report outcome JSON on stdout. This exercises the actual O_EXCL /
      // rename / read-back sequence across real processes — no hooks or
      // in-process simulation of the race.
      const lockPath = join(home, "state", "npm-install.lock");
      const deadPid = 4_194_303;
      writeFileSync(lockPath, `${JSON.stringify({ pid: deadPid, acquiredAt: "2026-12-12T00:00:00.000Z" })}\n`, "utf8");
      const racerScript = `
        import { existsSync as fileExists, readFileSync } from "node:fs";
        import { acquireUpdateInstallLock } from ${JSON.stringify(new URL("../core/update-state.ts", import.meta.url).pathname)};
        const lock = await acquireUpdateInstallLock({ timeoutMs: 1_000, path: process.argv[2] });
        if (lock === null) {
          process.stdout.write(JSON.stringify({ winner: false }));
        } else {
          await new Promise((resolve) => setTimeout(resolve, 2_500));
          const held = readFileSync(process.argv[2], "utf8");
          lock.release();
          const lockGoneAfterRelease = !fileExists(process.argv[2]);
          process.stdout.write(JSON.stringify({ winner: true, heldPid: JSON.parse(held).pid, lockGoneAfterRelease }));
        }
        process.exit(0);
      `;
      const spawnReal = await realSpawn();
      const racer = (name: string) =>
        new Promise<{ winner: boolean; heldPid?: number; lockGoneAfterRelease?: boolean }>((resolve, reject) => {
          const child = spawnReal(
            process.execPath,
            ["--import", "tsx", "--input-type=module", "-e", racerScript, name, lockPath],
            {
              cwd: new URL("../../", import.meta.url).pathname,
              stdio: ["ignore", "pipe", "pipe"],
            },
          );
          let out = "";
          child.stdout.on("data", (chunk: Buffer) => (out += chunk));
          child.on("close", (code) =>
            code === 0 ? resolve(JSON.parse(out)) : reject(new Error(`${name} exited ${code}`)),
          );
        });
      const [a, b] = await Promise.all([racer("a"), racer("b")]);
      const winners = [a, b].filter((r) => r.winner);
      // Exactly one racer owns the lock. The loser's timeout (1s) is shorter
      // than the winner's hold (2.5s), so a losing racer that kept waiting
      // — instead of the old double-rename bug granting both the lock —
      // gives up while the winner still holds. Under the bug both racers
      // won instantly via rename; here only the read-back-confirmed owner
      // wins.
      expect(winners).toHaveLength(1);
      const loser = [a, b].find((r) => !r.winner);
      expect(loser).toBeDefined();
      // The winner held a genuine child PID, still recorded in the file
      // right before its release — proof the loser never overwrote or
      // deleted the winner's lock mid-hold.
      expect(typeof winners[0].heldPid).toBe("number");
      expect(winners[0].lockGoneAfterRelease).toBe(true);
      expect(existsSync(lockPath)).toBe(false);
    }, 30_000);

    it("elects exactly one winner across repeated multi-process dead-holder takeovers", async () => {
      // Real multi-process regression for the guard-serialized takeover.
      // Racers wait on a shared gate so they hit the stale lock together,
      // hold the lock only briefly and append enter/exit events. Release
      // followed by a second acquisition is legal; overlapping holds are not.
      const rounds = Number(process.env.UPDATE_LOCK_TEST_ROUNDS ?? 3);
      const racers = Number(process.env.UPDATE_LOCK_TEST_RACERS ?? 4);
      const spawnReal = await realSpawn();
      const modulePath = new URL("../core/update-state.ts", import.meta.url).pathname;
      const racerScript = `
        import { appendFileSync, readFileSync } from "node:fs";
        import { acquireUpdateInstallLock } from ${JSON.stringify(modulePath)};
        while (true) {
          try { readFileSync(process.argv[2]); break; } catch { await new Promise((resolve) => setTimeout(resolve, 1)); }
        }
        const lock = await acquireUpdateInstallLock({ timeoutMs: 0, path: process.argv[1] });
        if (lock) {
          appendFileSync(process.argv[3], JSON.stringify({ event: "enter" }) + "\\n");
          const start = Date.now();
          while (Date.now() - start < 1) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
          lock.release();
          appendFileSync(process.argv[3], JSON.stringify({ event: "exit" }) + "\\n");
        }
        process.stdout.write(JSON.stringify({ winner: lock !== null }));
        process.exit(0);
      `;
      for (let round = 0; round < rounds; round += 1) {
        const lockPath = join(home, "state", `npm-install-${round}.lock`);
        const startPath = join(home, "state", `npm-install-${round}.start`);
        const eventPath = join(home, "state", `npm-install-${round}.events`);
        writeFileSync(
          lockPath,
          `${JSON.stringify({ pid: 4194303, acquiredAt: "2026-12-12T00:00:00.000Z" })}\n`,
          "utf8",
        );
        writeFileSync(eventPath, "", "utf8");
        const children = Array.from(
          { length: racers },
          (_, index) =>
            new Promise<void>((resolve, reject) => {
              const child = spawnReal(
                process.execPath,
                ["--import", "tsx", "--input-type=module", "-e", racerScript, lockPath, startPath, eventPath],
                {
                  cwd: new URL("../../", import.meta.url).pathname,
                  stdio: ["ignore", "pipe", "pipe"],
                },
              );
              let out = "";
              let err = "";
              child.stdout.on("data", (chunk: Buffer) => (out += chunk));
              child.stderr.on("data", (chunk: Buffer) => (err += chunk));
              child.on("close", (code) => {
                if (code !== 0) return reject(new Error(`racer ${index} exited ${code}: ${err}`));
                JSON.parse(out) as { winner: boolean };
                resolve();
              });
            }),
        );
        await new Promise((resolve) => setTimeout(resolve, 300));
        writeFileSync(startPath, "go", "utf8");
        await Promise.all(children);
        let depth = 0;
        for (const line of readFileSync(eventPath, "utf8").trim().split("\n").filter(Boolean)) {
          const event = JSON.parse(line) as { event: "enter" | "exit" };
          depth += event.event === "enter" ? 1 : -1;
          expect(depth, `round ${round} concurrent holders`).toBeLessThanOrEqual(1);
        }
      }
    }, 30_000);

    it("keeps the event loop live while waiting behind a live holder", async () => {
      // The old implementation spun on sleepSync (Atomics.wait), which froze
      // the event loop: any timer scheduled before the acquire would never
      // fire while waiting. With the async wait the timer must fire.
      const lockPath = join(home, "state", "npm-install.lock");
      // Our own pid probes alive in-process — indistinguishable from a live
      // cross-process holder for the lock's purposes.
      writeFileSync(
        lockPath,
        `${JSON.stringify({ pid: process.pid, acquiredAt: new Date().toISOString() })}\n`,
        "utf8",
      );
      let timerFired = false;
      setTimeout(() => (timerFired = true), 10);
      const lock = await acquireUpdateInstallLock({ timeoutMs: 700, path: lockPath });
      expect(lock).toBeNull();
      expect(timerFired).toBe(true);
    });

    it("clears a dead-pid takeover guard left behind by a crashed process", async () => {
      const lockPath = join(home, "state", "npm-install.lock");
      const guardPath = `${lockPath}.takeover.lock`;
      writeFileSync(
        lockPath,
        `${JSON.stringify({ pid: 4_194_303, acquiredAt: "2026-12-12T00:00:00.000Z" })}\n`,
        "utf8",
      );
      writeFileSync(guardPath, `${JSON.stringify({ pid: 4_194_303 })}\n`, "utf8");
      const lock = await acquireUpdateInstallLock({ timeoutMs: 0, path: lockPath });
      expect(lock).not.toBeNull();
      lock?.release();
      expect(existsSync(guardPath)).toBe(false);
    });

    it("does not clear a takeover guard held by a live process", async () => {
      const lockPath = join(home, "state", "npm-install.lock");
      const guardPath = `${lockPath}.takeover.lock`;
      writeFileSync(
        lockPath,
        `${JSON.stringify({ pid: process.pid, acquiredAt: new Date().toISOString() })}\n`,
        "utf8",
      );
      writeFileSync(guardPath, `${JSON.stringify({ pid: process.pid })}\n`, "utf8");
      const lock = await acquireUpdateInstallLock({ timeoutMs: 0, path: lockPath });
      expect(lock).toBeNull();
      expect(readFileSync(guardPath, "utf8")).toBe(`${JSON.stringify({ pid: process.pid })}\n`);
    });

    it("takes over a lock that is stale by age even when its holder pid is reused by a live process", async () => {
      const lockPath = join(home, "state", "npm-install.lock");
      // Our own live pid with an acquiredAt beyond the staleness ceiling:
      // the pre-fix code would probe the pid alive and wait out the whole
      // timeout; the fix must take over immediately.
      const stale = new Date(Date.now() - UPDATE_INSTALL_LOCK_STALE_MS - 60_000).toISOString();
      writeFileSync(lockPath, `${JSON.stringify({ pid: process.pid, acquiredAt: stale })}\n`, "utf8");
      const lock = await acquireUpdateInstallLock({ timeoutMs: 0, path: lockPath });
      expect(lock).not.toBeNull();
      lock?.release();
      expect(existsSync(lockPath)).toBe(false);
    });

    it("takes over an unreadable or corrupt lock file instead of waiting out the timeout", async () => {
      const lockPath = join(home, "state", "npm-install.lock");
      writeFileSync(lockPath, "not json at all", "utf8");
      const lock = await acquireUpdateInstallLock({ timeoutMs: 0, path: lockPath });
      expect(lock).not.toBeNull();
      lock?.release();
      expect(existsSync(lockPath)).toBe(false);
    });

    it("release does not delete a lock that was taken over by another process", async () => {
      // A stalled holder whose lock was stolen (dead-pid takeover while it
      // was alive mid-install) must not remove the new owner's lock.
      const lockPath = join(home, "state", "npm-install.lock");
      const deadPid = 4_194_303;
      writeFileSync(lockPath, `${JSON.stringify({ pid: deadPid, acquiredAt: "2026-12-12T00:00:00.000Z" })}\n`, "utf8");
      const stalled = await acquireUpdateInstallLock({ timeoutMs: 0, path: lockPath });
      expect(stalled).not.toBeNull();
      // Simulate the takeover: the file now records a different holder's
      // pid. A dead pid keeps the follow-up acquire deterministic; a pid
      // derived from process.pid can be alive on CI and block the takeover.
      writeFileSync(lockPath, `${JSON.stringify({ pid: deadPid, acquiredAt: new Date().toISOString() })}\n`, "utf8");
      stalled?.release();
      // The takeover owner's lock must survive the stalled holder's release.
      expect(existsSync(lockPath)).toBe(true);
      const owner = await acquireUpdateInstallLock({ timeoutMs: 0, path: lockPath });
      expect(owner).not.toBeNull();
      owner?.release();
      expect(existsSync(lockPath)).toBe(false);
    });

    it("clears a stale record for the same spec before spawning", async () => {
      vi.useFakeTimers();
      const recordPath = join(home, "state", "daemon-update-install.json");
      // A leftover SUCCESS record from a previous attempt with the same spec.
      writeDetachedInstallRecord(
        {
          spec: "0.6.0",
          pid: 99,
          startedAt: "2026-12-12T00:00:00.000Z",
          finishedAt: "2026-12-12T00:01:00.000Z",
          ok: true,
          detail: "0.6.0",
        },
        recordPath,
      );
      const pending = installGlobalSpec("0.6.0", { output: () => {} });
      // If the stale record survived, the first poll would see ok:true and
      // resolve immediately. Driving past the deadline instead proves the
      // slot was cleared and nothing new ever landed.
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 40_000);
      await expect(pending).resolves.toMatchObject({ ok: false, reasonCode: "npm_timeout" });
      expect(existsSync(recordPath)).toBe(false);
      expect(spawnMock).toHaveBeenCalledTimes(1);
    }, 30_000);
  });
});
