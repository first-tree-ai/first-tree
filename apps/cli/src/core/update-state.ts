import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type UpdateAttempt, updateAttemptSchema } from "@first-tree/shared";
import { defaultHome } from "@first-tree/shared/config";

/**
 * Outcome of the last self-update attempt this client ran. Persisted to disk
 * so two independent paths can read it:
 *
 *   1. `update-glue.createExecuteUpdate` — uses the `blocked` state as a
 *      cross-restart loop guard: if the previous attempt installed the same
 *      target version but the running CLI never advanced past the prior
 *      `currentBefore`, we refuse to retry. This is the safety net that
 *      stops a managed service from triggering systemd's StartLimit
 *      ("Start request repeated too quickly" → service stops, client
 *      goes offline) when an install path is silently broken — for
 *      example, an old `npm latest` dist-tag that resolves to the same
 *      version the client is already running.
 *
 *   2. The WebSocket `client:register` frame — the client SDK reads the
 *      most recent record and ships it to the server, which persists it
 *      into `clients.metadata.lastUpdateAttempt` so the admin dashboard
 *      can surface "X clients failed to self-update — last reason: …".
 *      Without this, an EACCES or network-blip failure only shows up in
 *      the local `client.log`, which operators don't see until they SSH
 *      into the machine.
 *
 * The on-the-wire shape is owned by `updateAttemptSchema` in shared. The
 * file lives at `${defaultHome()}/state/update-state.json`. The
 * `state/` subdirectory is created on first write — it's separate from
 * `config/` (user-edited) and `logs/` (high-volume) so future
 * machine-managed state has a home that's intentional, not "wherever a
 * helper happened to drop a file".
 */
export type UpdateState = {
  /** Always-overwritten — newest attempt only. */
  last: UpdateAttempt;
};

/**
 * Override-able location of the state file. Production code uses the
 * default; tests pass a temp path so they don't stomp on the real
 * `<FIRST_TREE_HOME>/state/update-state.json`.
 */
export function defaultUpdateStatePath(): string {
  return join(defaultHome(), "state", "update-state.json");
}

/** Read the most recent attempt, or `null` if no attempt has ever been recorded. */
export function readUpdateState(path: string = defaultUpdateStatePath()): UpdateState | null {
  if (!existsSync(path)) return null;
  try {
    const raw = readFileSync(path, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const last = updateAttemptSchema.safeParse((parsed as { last?: unknown }).last);
    if (!last.success) return null;
    return { last: last.data };
  } catch {
    // Corrupt or unreadable — treat as "no state". Better than crashing
    // the CLI on a malformed JSON we can't recover from anyway; the next
    // attempt overwrites it.
    return null;
  }
}

/**
 * Persist the given attempt as the most recent record. Atomic in the
 * single-writer sense — only `update-glue.createExecuteUpdate` writes to
 * this file, and a CLI process never runs two `executeUpdate` calls
 * concurrently (UpdateManager's `updateInFlight` lock guarantees it).
 */
export function recordUpdateAttempt(attempt: UpdateAttempt, path: string = defaultUpdateStatePath()): void {
  mkdirSync(dirname(path), { recursive: true });
  const payload: UpdateState = { last: attempt };
  writeFileSync(path, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
}

/**
 * `true` when the last recorded attempt was `blocked` for *this exact
 * target version*. Server moving on to a different version clears the
 * block automatically — only the specific (target, machine) pair stays
 * frozen. Loop guard does not block on `failed`: those should retry
 * (transient EACCES / network), and the UpdateManager already handles
 * the back-off via "next welcome frame".
 */
export function isLoopGuarded(target: string, path: string = defaultUpdateStatePath()): boolean {
  const state = readUpdateState(path);
  if (!state) return false;
  return state.last.result === "blocked" && state.last.target === target;
}

/**
 * Hand-off record written by the detached update-install child (see
 * `update.ts` `installGlobalSpec`). The daemon's npm install now runs
 * outside the service supervisor's kill scope, so the in-process child
 * exit is no longer the completion signal — the detached child writes
 * this file as its last action, and the waiting daemon treats the file
 * as the only trustworthy "install finished" proof.
 */
export type DetachedInstallRecord = {
  /** Exact spec the child was asked to install (echo-back guards races). */
  spec: string;
  /** Detached child's PID at spawn (diagnostics only, may be recycled). */
  pid: number | null;
  startedAt: string;
  finishedAt: string;
  ok: boolean;
  /** npm stdout tail / error message when ok=false; parsed version when ok=true. */
  detail: string | null;
};

function detachedInstallRecordPath(): string {
  return join(defaultHome(), "state", "daemon-update-install.json");
}

export function writeDetachedInstallRecord(record: DetachedInstallRecord, path?: string): void {
  const target = path ?? detachedInstallRecordPath();
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
}

/**
 * Read the most recent detached-install record. Returns `null` for a
 * missing, malformed, or stale-spec record — the caller re-checks `spec`
 * against what IT spawned so a leftover file from an older attempt can
 * never be mistaken for this attempt's completion.
 */
export function readDetachedInstallRecord(
  spec: string,
  path: string = detachedInstallRecordPath(),
): DetachedInstallRecord | null {
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const record = parsed as Partial<DetachedInstallRecord>;
    if (record.spec !== spec) return null;
    if (typeof record.ok !== "boolean") return null;
    if (typeof record.startedAt !== "string" || typeof record.finishedAt !== "string") return null;
    return {
      spec: record.spec,
      pid: typeof record.pid === "number" ? record.pid : null,
      startedAt: record.startedAt,
      finishedAt: record.finishedAt,
      ok: record.ok,
      detail: typeof record.detail === "string" ? record.detail : null,
    };
  } catch {
    return null;
  }
}

export type { UpdateAttempt } from "@first-tree/shared";

/**
 * Cross-process npm-install mutex (first-tree#2394 round 5). The daemon's
 * detached install and an operator's `first-tree upgrade` are separate
 * processes that both run `npm install -g` against the same global prefix —
 * concurrent reify is exactly the half-written-`node_modules` corruption
 * this issue exists to prevent. A lock file with an exclusively-created
 * `wx` write (O_EXCL) gives a race-free acquire across processes; the
 * holder's PID enables stale-lock takeover when a holder died without
 * cleanup (SIGKILL, power loss).
 */
export type UpdateInstallLock = {
  /** Remove the lock file. Only call when you hold the lock. Safe to call twice. */
  release: () => void;
};

export const UPDATE_INSTALL_LOCK_TIMEOUT_MS = 30 * 1000;

function updateInstallLockPath(path?: string): string {
  return path ?? join(defaultHome(), "state", "npm-install.lock");
}

function processAlive(pid: number): boolean {
  if (pid === process.pid) return true;
  try {
    // Signal 0 probes liveness without signalling. ESRCH → dead.
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Acquire the cross-process install lock, or `null` when another live
 * process holds it. A lock whose recorded PID is dead is taken over
 * (rewritten) instead of blocking forever. The timeout bounds how long an
 * operator's upgrade waits behind the daemon's install before giving up
 * with a clear reason; pass 0 to fail immediately.
 */
export function acquireUpdateInstallLock(options?: { timeoutMs?: number; path?: string }): UpdateInstallLock | null {
  const timeoutMs = options?.timeoutMs ?? UPDATE_INSTALL_LOCK_TIMEOUT_MS;
  const lockPath = updateInstallLockPath(options?.path);
  mkdirSync(dirname(lockPath), { recursive: true });
  const deadline = Date.now() + Math.max(0, timeoutMs);
  const payload = JSON.stringify({ pid: process.pid, acquiredAt: new Date().toISOString() });
  while (true) {
    try {
      // "wx": fail if the file exists — the only race-free primitive Node has.
      writeFileSync(lockPath, `${payload}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
      return { release: () => rmSyncSafe(lockPath) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    // Lock exists — stale takeover if its holder is provably dead.
    try {
      const holder = JSON.parse(readFileSync(lockPath, "utf8")) as { pid?: unknown };
      const pid = typeof holder.pid === "number" ? holder.pid : null;
      if (pid !== null && !processAlive(pid)) {
        // Takeover replaces the file in one step; two dead-holder racers
        // may both win one rename, but only one rewrite survives and the
        // loser's next writeFileSync re-acquires cleanly.
        const tmp = `${lockPath}.${process.pid}.takeover`;
        writeFileSync(tmp, `${payload}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
        renameSync(tmp, lockPath);
        return { release: () => rmSyncSafe(lockPath) };
      }
    } catch {
      // Unreadable lock: treat as held by someone (fail closed).
    }
    if (Date.now() >= deadline) return null;
    sleepSync(250);
  }
}

function rmSyncSafe(path: string): void {
  try {
    rmSync(path, { force: true });
  } catch {
    // already gone — releasing a lock twice must not throw
  }
}

function sleepSync(ms: number): void {
  // No cross-process-safe async needed here: callers hold no event-loop
  // obligations while installing, and Atomics.wait needs a SharedArrayBuffer
  // unavailable in some contexts.
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // busy-wait in 50ms slices keeps this simple and bounded
    const slice = Math.min(50, end - Date.now());
    if (slice <= 0) break;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, slice);
  }
}
