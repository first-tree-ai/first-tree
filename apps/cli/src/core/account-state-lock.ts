import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { defaultHome } from "@first-tree/shared/config";

/**
 * Process-wide lock that serializes local account-state changes (login /
 * client switch). A lock left behind by a dead process is reclaimed.
 */
const heldAccountLocks = new Set<string>();

export class AccountStateMutationBusyError extends Error {
  constructor(options?: ErrorOptions) {
    super("Another First Tree account state change is already running.", options);
    this.name = "AccountStateMutationBusyError";
  }
}

export async function withAccountStateMutationLockAsync<T>(action: () => Promise<T>, home = defaultHome()): Promise<T> {
  const release = acquireAccountStateMutationLock(home);
  try {
    return await action();
  } finally {
    release();
  }
}

function acquireAccountStateMutationLock(home: string): () => void {
  const path = join(home, "state", "account-state.lock");
  if (heldAccountLocks.has(path)) return () => undefined;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  removeStalePidLock(path);
  let descriptor: number;
  try {
    descriptor = openSync(path, "wx", 0o600);
  } catch (error) {
    if (errorCode(error) === "EEXIST") throw new AccountStateMutationBusyError({ cause: error });
    throw error;
  }
  heldAccountLocks.add(path);
  writeFileSync(descriptor, `${process.pid}\n`, "utf8");
  return () => {
    heldAccountLocks.delete(path);
    closeSync(descriptor);
    rmSync(path, { force: true });
  };
}

function removeStalePidLock(path: string): void {
  try {
    const owner = Number(readFileSync(path, "utf8").trim());
    if (!Number.isInteger(owner) || owner <= 0) return;
    try {
      process.kill(owner, 0);
    } catch (error) {
      if (errorCode(error) === "ESRCH") rmSync(path, { force: true });
    }
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
  }
}

function errorCode(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error ? Reflect.get(error, "code") : undefined;
}
