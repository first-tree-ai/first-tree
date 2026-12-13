import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { defaultHome } from "@first-tree/shared/config";

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String(Reflect.get(error, "code"))
    : undefined;
}

/**
 * Canonical form of the daemon-owned state anchor (`FIRST_TREE_HOME`, the
 * parent of `data/`, `config/`, `logs/` — and therefore of every agent
 * workspace `<data>/workspaces/<agent>` and legacy per-chat dir
 * `<workspaceRoot>/<chatId>`).
 *
 * first-tree#2449 (Half A): `FIRST_TREE_HOME` is routinely spelled through an
 * OS alias on macOS (`/tmp` vs `/private/tmp`, `/var/folders/…` vs
 * `/private/var/folders/…`). The old predicate required
 * `realpathSync(absolute) === resolve(absolute)` on the whole path, so any
 * agent workspace under such a prefix was refused outright — even though
 * nothing about it is attacker-controlled. The anchor is the trust boundary:
 * above it, realpath may legitimately differ (OS aliases); at or below it,
 * the canonical location must still land inside the anchor and every
 * component below is still checked.
 *
 * Realpath of a not-yet-existing anchor is impossible (first boot), so the
 * resolved literal path stands in — component creation still goes through
 * `ensureTrustedWorkspaceRoot`'s per-component mkdir + verify loop, which
 * builds below the anchor's canonical form anyway.
 *
 * Lazy call at use time (never module-load): `FIRST_TREE_HOME` is set by the
 * CLI channel-env side effect before client code runs; a top-level const
 * here would break multi-env isolation (see
 * `apps/cli/src/__tests__/no-toplevel-default-home-const.test.ts`).
 */
function trustedAnchor(): string {
  const anchor = resolve(defaultHome());
  try {
    return realpathSync(anchor);
  } catch {
    return anchor;
  }
}

/**
 * True when the canonical path stays at or below the canonical anchor. This
 * is the security-relevant direction: realpath collapses OS aliases (so
 * `/tmp/ft/...` canonicalizes under `/private/tmp/ft/...`) but it does NOT
 * hide a symlink whose target escapes the anchor — a link inside the anchored
 * tree pointing outside canonicalizes OUTSIDE the anchor and is refused
 * exactly as before. Symlink escapes therefore stay refused (SEC-003 / #1609).
 */
function canonicalIsInsideAnchor(canonical: string, anchor: string): boolean {
  return canonical === anchor || canonical.startsWith(anchor + sep);
}

export function requireTrustedDirectory(path: string, label: string): string {
  const absolute = resolve(path);
  const stat = lstatSync(absolute);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`${label} must be a real directory and must not be a symlink: ${absolute}`);
  }
  const canonical = realpathSync(absolute);
  if (canonical !== absolute && !canonicalIsInsideAnchor(canonical, trustedAnchor())) {
    throw new Error(`${label} must not traverse a symlinked or aliased ancestor: ${absolute}`);
  }
  return canonical;
}

export function ensureTrustedWorkspaceRoot(path: string): string {
  const absolute = resolve(path);
  try {
    requireTrustedDirectory(absolute, "Agent workspace root");
    return absolute;
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
  }

  const missing: string[] = [];
  let existing = absolute;
  while (true) {
    try {
      requireTrustedDirectory(existing, "Agent workspace ancestor");
      break;
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
    }
    const parent = dirname(existing);
    if (parent === existing) {
      throw new Error(`Agent workspace root has no trusted existing ancestor: ${absolute}`);
    }
    missing.unshift(basename(existing));
    existing = parent;
  }

  let parent = requireTrustedDirectory(existing, "Agent workspace ancestor");
  for (const name of missing) {
    const child = join(parent, name);
    try {
      mkdirSync(child, { mode: 0o700 });
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error;
    }
    const childReal = requireTrustedDirectory(child, "Agent workspace path component");
    if (dirname(childReal) !== parent) {
      throw new Error(`Agent workspace path component escaped its trusted parent: ${child}`);
    }
    parent = childReal;
  }
  return absolute;
}

export function ensureTrustedChildDirectory(parent: string, name: string, label: string): string {
  const parentReal = requireTrustedDirectory(parent, `${label} parent`);
  const child = join(parentReal, name);
  try {
    mkdirSync(child, { mode: 0o700 });
  } catch (error) {
    if (errorCode(error) !== "EEXIST") throw error;
  }
  const childReal = requireTrustedDirectory(child, label);
  if (dirname(childReal) !== parentReal) {
    throw new Error(`${label} must be a direct child of its trusted parent: ${child}`);
  }
  return childReal;
}

/** Atomically replace the directory entry itself, never following an existing symlink. */
export function atomicWriteTrustedFile(path: string, content: string): void {
  const parent = requireTrustedDirectory(dirname(path), "Publication file parent");
  const destination = join(parent, basename(path));
  const tmp = join(parent, `.${basename(path)}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    writeFileSync(tmp, content, { encoding: "utf8", flag: "wx", mode: 0o600 });
    renameSync(tmp, destination);
  } catch (error) {
    try {
      unlinkSync(tmp);
    } catch {
      // Best-effort cleanup; surface the original publication failure.
    }
    throw error;
  }
}
