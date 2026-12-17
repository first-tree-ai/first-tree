import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, parse, resolve, sep } from "node:path";
import { defaultHome } from "@first-tree/shared/config";

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String(Reflect.get(error, "code"))
    : undefined;
}

/**
 * Canonical form of a path that may not exist yet: realpath the longest
 * existing, resolvable ancestor and keep a missing tail literal. Applied
 * identically to both sides of the anchor comparison (#2449): a workspace path
 * only reaches the comparison once it exists (so this is its realpath, with no
 * missing tail), while `FIRST_TREE_HOME` may still be uncreated on first boot.
 * A segment that is unresolvable for any other reason (not a directory,
 * unreadable, a link loop) also stays literal — a literal spelling cannot
 * contain a canonical path, so the comparison then fails closed.
 */
function canonicalizeExistingPrefix(path: string): string {
  let existing = path;
  const missing: string[] = [];
  while (true) {
    try {
      return join(realpathSync(existing), ...missing);
    } catch {
      // Ancestor not resolvable yet; retry one level up.
    }
    const parent = dirname(existing);
    if (parent === existing) return path;
    missing.unshift(basename(existing));
    existing = parent;
  }
}

/**
 * Canonical form of the daemon-owned state anchor (`FIRST_TREE_HOME`), the
 * trust boundary for every agent workspace (`<data>/workspaces/<agent>`) and
 * legacy per-chat dir (`<workspaceRoot>/<chatId>`).
 *
 * first-tree#2449 (Half A): `FIRST_TREE_HOME` is routinely spelled through an
 * OS alias on macOS (`/tmp` vs `/private/tmp`, `/var/folders/…` vs
 * `/private/var/folders/…`). The old predicate required
 * `realpathSync(absolute) === resolve(absolute)` on the whole path, so any
 * agent workspace under such a prefix was refused outright — even though
 * nothing about it is attacker-controlled. The anchor is the trust boundary:
 * above it, realpath may legitimately differ (OS aliases); at or below it,
 * every component is still checked (see `symlinkInAnchoredTree`).
 *
 * Lazy call at use time (never module-load): `FIRST_TREE_HOME` is set by the
 * CLI channel-env side effect before client code runs; a top-level const
 * here would break multi-env isolation (see
 * `apps/cli/src/__tests__/no-toplevel-default-home-const.test.ts`).
 */
function trustedAnchor(): string {
  return canonicalizeExistingPrefix(resolve(defaultHome()));
}

/**
 * Canonical spelling of `existing` when it is a verified real directory
 * strictly ABOVE the anchor and `existing` is at or above the home spelling —
 * e.g. the OS alias `/tmp` while the home leaf `<FIRST_TREE_HOME>` itself does
 * not exist yet on first use. Undefined in every other case (a link inside
 * the anchor, a directory below the home, non-directories, canonical escapes),
 * so the strict predicate at or below the anchor stays exactly as before. The
 * filesystem root has no spelling of its own and counts as above every
 * non-root anchor, matching `canonicalAboveAnchor`.
 */
function verifiedCanonicalAncestorAboveAnchor(existing: string, home: string, anchor: string): string | undefined {
  if (existing !== home && !home.startsWith(existing + sep)) return undefined;
  try {
    const canonical = realpathSync(existing);
    if (!statSync(canonical).isDirectory()) return undefined;
    return canonicalAboveAnchor(canonical, anchor) ? canonical : undefined;
  } catch {
    return undefined;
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

/**
 * True when the canonical `dir` is strictly above the anchor. The root has no
 * spelling of its own, so it counts as above every non-root anchor.
 */
function canonicalAboveAnchor(dir: string, anchor: string): boolean {
  return dir !== anchor && (dir === parse(anchor).root || anchor.startsWith(dir + sep));
}

/**
 * A link component is part of the trusted spelling only when it sits on
 * `FIRST_TREE_HOME`'s own path (the OS aliases and operator links used to
 * spell the home). Such a link may have a canonical parent unrelated to the
 * anchor (e.g. `~/work -> /Volumes/work` with `FIRST_TREE_HOME=~/work/ft`),
 * so it cannot be classified by its parent's canonical position.
 */
function spellsHomeAncestor(prefix: string, home: string): boolean {
  return home.startsWith(prefix + sep);
}

/**
 * The first symlinked component of `absolute` that lies in the anchored tree,
 * or undefined. Issue #2449 option 1: every workspace-path component at or
 * below the anchor is still compared with lstat.
 *
 * A link below the anchor re-opens the SEC-003 write-follow surface whatever
 * its target is: one agent's workspace can link to an ancestor outside the
 * anchor and spell the rest of the path back in (`<workspaces>/agent-a/hop ->
 * /tmp`, then `.../hop/ft/data/workspaces/agent-b`), and the final realpath
 * lands inside the anchor even though the walk left it. So the source side
 * decides: a link whose canonical parent is at or below the anchor is refused
 * regardless of its target. A link whose canonical parent is strictly above
 * the anchor is an OS alias or operator link and stays allowed, as do links
 * that spell an ancestor of `FIRST_TREE_HOME` itself (see
 * `spellsHomeAncestor`). Links whose target is at or inside the anchor stay
 * refused as before, which keeps the outside-link-reaching-in case closed.
 */
function symlinkInAnchoredTree(absolute: string, anchor: string): string | undefined {
  const home = resolve(defaultHome());
  let prefix = parse(absolute).root;
  for (const name of absolute.slice(prefix.length).split(sep)) {
    prefix = join(prefix, name);
    if (!lstatSync(prefix).isSymbolicLink()) continue;
    if (canonicalIsInsideAnchor(realpathSync(prefix), anchor)) return prefix;
    if (spellsHomeAncestor(prefix, home)) continue;
    if (!canonicalAboveAnchor(realpathSync(dirname(prefix)), anchor)) return prefix;
  }
  return undefined;
}

export function requireTrustedDirectory(path: string, label: string): string {
  const absolute = resolve(path);
  const stat = lstatSync(absolute);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`${label} must be a real directory and must not be a symlink: ${absolute}`);
  }
  const canonical = realpathSync(absolute);
  if (canonical !== absolute) {
    const anchor = trustedAnchor();
    const linked = symlinkInAnchoredTree(absolute, anchor);
    if (linked !== undefined || !canonicalIsInsideAnchor(canonical, anchor)) {
      throw new Error(`${label} must not traverse a symlinked or aliased ancestor: ${linked ?? absolute}`);
    }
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
  let parent: string;
  while (true) {
    try {
      parent = requireTrustedDirectory(existing, "Agent workspace ancestor");
      break;
    } catch (error) {
      if (errorCode(error) !== "ENOENT") {
        const home = resolve(defaultHome());
        const anchor = trustedAnchor();
        const underHome = absolute === home || absolute.startsWith(home + sep);
        const canonical = underHome ? verifiedCanonicalAncestorAboveAnchor(existing, home, anchor) : undefined;
        if (canonical === undefined) throw error;
        parent = canonical;
        break;
      }
    }
    const next = dirname(existing);
    if (next === existing) {
      throw new Error(`Agent workspace root has no trusted existing ancestor: ${absolute}`);
    }
    missing.unshift(basename(existing));
    existing = next;
  }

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
