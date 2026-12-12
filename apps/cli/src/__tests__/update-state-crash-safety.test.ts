import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isLoopGuarded, readUpdateState, recordUpdateAttempt } from "../core/update-state.js";

// PERF-058: a crash or power loss in the middle of persisting the loop-guard
// state must not destroy the previous record. The failure is injected at
// `writeFileSync` (partial write, then throw) so both the truncating writer and
// the temp-file+rename writer take the same fault path: in the old code the
// partial bytes land on the destination, in the fixed code they land on a
// temporary file that is never renamed into place.
const { fault } = vi.hoisted(() => ({ fault: { enabled: false } }));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    writeFileSync: vi.fn((...args: Parameters<typeof actual.writeFileSync>) => {
      const [target, data] = args;
      if (fault.enabled && typeof data === "string" && target !== undefined) {
        // Simulate a process death midway through the write: half the payload
        // reaches the file, then the syscall fails.
        (actual.writeFileSync as (...writeArgs: unknown[]) => void)(target, data.slice(0, Math.floor(data.length / 2)));
        throw Object.assign(new Error("simulated write failure (ENOSPC)"), { code: "ENOSPC" });
      }
      return (actual.writeFileSync as (...writeArgs: unknown[]) => void)(...args);
    }),
  };
});

const blockedAttempt = {
  result: "blocked" as const,
  target: "0.14.9",
  currentBefore: "0.14.8",
  installedVersion: "0.14.8",
  reason: "no advance",
  at: "2026-05-20T00:00:00.000Z",
};

describe("update-state crash safety", () => {
  let dir: string;
  let path: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ftHub-update-state-crash-"));
    path = join(dir, "state", "update-state.json");
    fault.enabled = false;
  });

  afterEach(() => {
    fault.enabled = false;
    rmSync(dir, { recursive: true, force: true });
  });

  it("keeps the previous blocked guard intact when the next write is interrupted", () => {
    recordUpdateAttempt(blockedAttempt, path);

    fault.enabled = true;
    expect(() =>
      recordUpdateAttempt(
        {
          result: "ok",
          target: "0.14.9",
          currentBefore: "0.14.8",
          installedVersion: "0.14.9",
          reason: null,
          at: "2026-05-20T00:05:00.000Z",
        },
        path,
      ),
    ).toThrow();

    // The guard must still hold, otherwise the broken update retries forever.
    expect(isLoopGuarded("0.14.9", path)).toBe(true);
    expect(readUpdateState(path)?.last).toMatchObject({ result: "blocked", target: "0.14.9" });
  });

  it("does not create a partial state file when the first write is interrupted", () => {
    fault.enabled = true;
    expect(() => recordUpdateAttempt(blockedAttempt, path)).toThrow();

    expect(existsSync(path)).toBe(false);
    // A half-written state file must not be left behind for the next process
    // to parse — `readUpdateState` would only fall back to "no state".
    expect(existsSync(dirname(path)) ? readdirSync(dirname(path)) : []).toEqual([]);
  });

  it("leaves no temporary files behind after an uninterrupted write", () => {
    recordUpdateAttempt(blockedAttempt, path);
    expect(readdirSync(dirname(path))).toEqual(["update-state.json"]);
  });

  it("keeps the file readable and correctly permissioned after a normal write", () => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ last: blockedAttempt }), { mode: 0o600 });

    recordUpdateAttempt(
      {
        result: "ok",
        target: "0.15.0",
        currentBefore: "0.14.8",
        installedVersion: "0.15.0",
        reason: null,
        at: "2026-05-21T00:00:00.000Z",
      },
      path,
    );

    const raw = readFileSync(path, "utf8");
    expect(JSON.parse(raw)).toEqual({
      last: {
        result: "ok",
        target: "0.15.0",
        currentBefore: "0.14.8",
        installedVersion: "0.15.0",
        reason: null,
        at: "2026-05-21T00:00:00.000Z",
      },
    });
    expect(raw.endsWith("\n")).toBe(true);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });
});
