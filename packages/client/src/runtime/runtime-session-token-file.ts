import { createHash, randomUUID } from "node:crypto";
import {
  type BigIntStats,
  chmodSync,
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

const DEFAULT_LOCK_ACQUIRE_TIMEOUT_MS = 5_000;
const DEFAULT_LOCK_RETRY_DELAY_MS = 10;
const LOCK_WAIT_BUFFER = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));

export type RuntimeSessionTokenCleanupResult = "removed" | "missing" | "empty" | "mismatch";

export type RuntimeSessionTokenFileOptions = {
  lockAcquireTimeoutMs?: number;
  lockRetryDelayMs?: number;
};

/**
 * Owns the stable per-agent runtime-session token file.
 *
 * The token itself is the generation identity: a successful write returns its
 * SHA-256 digest for the owning AgentSlot to keep in memory. Both replacement
 * and compare-and-delete run under the same cross-process per-agent lock.
 */
export class RuntimeSessionTokenFile {
  readonly path: string;
  readonly lockPath: string;
  private readonly lockAcquireTimeoutMs: number;
  private readonly lockRetryDelayMs: number;
  private cachedToken: string | undefined;
  private cachedTokenPath: string | null = null;
  private cachedTokenDev = 0n;
  private cachedTokenIno = 0n;
  private cachedTokenMtimeNs = 0n;
  private cachedTokenCtimeNs = 0n;
  private cachedTokenSize = -1n;
  private cachedTokenRaw: string | undefined;

  constructor(path: string, options: RuntimeSessionTokenFileOptions = {}) {
    this.path = path;
    this.lockPath = `${path}.lock`;
    this.lockAcquireTimeoutMs = options.lockAcquireTimeoutMs ?? DEFAULT_LOCK_ACQUIRE_TIMEOUT_MS;
    this.lockRetryDelayMs = options.lockRetryDelayMs ?? DEFAULT_LOCK_RETRY_DELAY_MS;
  }

  persist(token: string): string {
    const normalizedToken = token.trim();
    if (!normalizedToken) {
      throw new Error("Cannot persist an empty runtime session token.");
    }

    return this.withMutationLock(() => {
      this.writeAtomically(normalizedToken);
      return digestRuntimeSessionToken(normalizedToken);
    });
  }

  read(): string | undefined {
    // PERF-042: cross-process token handoff only changes through persist()
    // (single writer, atomic rename). The cache identity includes the path and
    // dev + ino (+ ctime/mtime nanoseconds), so a same-size replacement with a
    // restored mtime is still detected. Windows reports ino 0; there the file
    // content is the identity and is retained for comparison.
    try {
      const stats = statSync(this.path, { bigint: true });
      if (this.cacheMatches(stats)) {
        if (inodeIdentityUsable(stats)) return this.cachedToken;
        const raw = readFileSync(this.path, "utf8");
        if (raw === this.cachedTokenRaw) return this.cachedToken;
        return this.remember(raw, stats);
      }
      return this.remember(readFileSync(this.path, "utf8"), stats);
    } catch {
      this.resetCacheForTests();
      return undefined;
    }
  }

  removeIfOwned(expectedDigest: string): RuntimeSessionTokenCleanupResult {
    return this.withMutationLock(() => {
      let token: string;
      try {
        token = readFileSync(this.path, "utf8").trim();
      } catch (error) {
        if (errorCode(error) === "ENOENT") return "missing";
        throw new Error("Failed to read the runtime session token during owned cleanup.", { cause: error });
      }

      if (!token) return "empty";
      if (digestRuntimeSessionToken(token) !== expectedDigest) return "mismatch";

      rmSync(this.path);
      return "removed";
    });
  }

  private withMutationLock<T>(action: () => T): T {
    this.ensurePrivateDirectory();
    const descriptor = this.acquireMutationLock();

    let outcome: { ok: true; value: T } | { ok: false; error: unknown };
    try {
      outcome = { ok: true, value: action() };
    } catch (error) {
      outcome = { ok: false, error };
    }

    let releaseError: unknown;
    try {
      closeSync(descriptor);
      rmSync(this.lockPath);
    } catch (error) {
      releaseError = error;
    }

    if (!outcome.ok) {
      if (releaseError) {
        throw new AggregateError(
          [outcome.error, releaseError],
          "Runtime session token mutation and lock release both failed.",
        );
      }
      throw outcome.error;
    }
    if (releaseError) {
      throw new Error("Failed to release the runtime session token mutation lock.", { cause: releaseError });
    }
    return outcome.value;
  }

  private ensurePrivateDirectory(): void {
    const directory = dirname(this.path);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    chmodSync(directory, 0o700);
  }

  /** Test-only cache reset (see {@link clearRuntimeSessionTokenCacheForTests}). */
  resetCacheForTests(): void {
    this.cachedToken = undefined;
    this.cachedTokenPath = null;
    this.cachedTokenDev = 0n;
    this.cachedTokenIno = 0n;
    this.cachedTokenMtimeNs = 0n;
    this.cachedTokenCtimeNs = 0n;
    this.cachedTokenSize = -1n;
    this.cachedTokenRaw = undefined;
  }

  private cacheMatches(stats: BigIntStats): boolean {
    if (
      this.cachedTokenPath !== this.path ||
      this.cachedTokenSize !== stats.size ||
      this.cachedTokenMtimeNs !== stats.mtimeNs ||
      this.cachedTokenCtimeNs !== stats.ctimeNs
    ) {
      return false;
    }
    if (inodeIdentityUsable(stats)) {
      return this.cachedTokenIno === stats.ino && this.cachedTokenDev === stats.dev;
    }
    return this.cachedTokenRaw !== undefined;
  }

  private remember(raw: string, stats: BigIntStats): string | undefined {
    const token = raw.trim();
    this.cachedToken = token || undefined;
    this.cachedTokenPath = this.path;
    this.cachedTokenDev = stats.dev;
    this.cachedTokenIno = stats.ino;
    this.cachedTokenMtimeNs = stats.mtimeNs;
    this.cachedTokenCtimeNs = stats.ctimeNs;
    this.cachedTokenSize = stats.size;
    this.cachedTokenRaw = inodeIdentityUsable(stats) ? undefined : raw;
    return this.cachedToken;
  }

  private acquireMutationLock(): number {
    const deadline = Date.now() + Math.max(0, this.lockAcquireTimeoutMs);

    while (true) {
      try {
        const descriptor = openSync(this.lockPath, "wx", 0o600);
        try {
          writeFileSync(descriptor, `${process.pid}\n`, "utf8");
        } catch (error) {
          closeSync(descriptor);
          rmSync(this.lockPath, { force: true });
          throw error;
        }
        return descriptor;
      } catch (error) {
        if (errorCode(error) !== "EEXIST") {
          throw new Error("Failed to acquire the runtime session token mutation lock.", { cause: error });
        }

        // A pathname-only stale-lock delete cannot prove that the path still
        // names the lock it inspected. Leave every existing lock untouched;
        // bind fails unavailable and cleanup preserves the token on timeout.
        const remainingMs = deadline - Date.now();
        if (remainingMs <= 0) {
          throw new Error("Timed out acquiring the runtime session token mutation lock.", { cause: error });
        }
        sleepSync(Math.min(Math.max(1, this.lockRetryDelayMs), remainingMs));
      }
    }
  }

  private writeAtomically(token: string): void {
    let temporaryPath: string | null = `${this.path}.tmp.${process.pid}.${randomUUID()}`;
    try {
      writeFileSync(temporaryPath, `${token}\n`, { encoding: "utf8", mode: 0o600 });
      chmodSync(temporaryPath, 0o600);
      renameSync(temporaryPath, this.path);
      temporaryPath = null;
      chmodSync(this.path, 0o600);
    } finally {
      if (temporaryPath) rmSync(temporaryPath, { force: true });
    }
  }
}

export function digestRuntimeSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Test-only: forget the in-memory token cache so a fresh store re-reads. */
export function clearRuntimeSessionTokenCacheForTests(store: RuntimeSessionTokenFile): void {
  store.resetCacheForTests();
}

function sleepSync(ms: number): void {
  Atomics.wait(LOCK_WAIT_BUFFER, 0, 0, ms);
}

// Windows has no stable inode identity; fall back to comparing content.
function inodeIdentityUsable(stats: BigIntStats): boolean {
  return process.platform !== "win32" && stats.ino !== 0n;
}

function errorCode(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error ? Reflect.get(error, "code") : undefined;
}
