import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withSourcePublicationLock } from "../runtime/context-source.js";
import {
  atomicWriteTrustedFile,
  ensureTrustedWorkspaceRoot,
  requireTrustedDirectory,
} from "../runtime/trusted-workspace-paths.js";
import { acquireAgentHome } from "../runtime/workspace.js";

/**
 * first-tree#2449 Half A: `FIRST_TREE_HOME` spelled through an alias (`/tmp`
 * vs `/private/tmp`, `/var/folders/…` vs `/private/var/folders/…`, or an
 * operator link above the home) used to be refused outright by the strict
 * `realpath === resolve` predicate. The fix anchors the comparison at
 * `FIRST_TREE_HOME`: above the anchor, realpath may differ; at or below it,
 * every symlinked component must still be refused.
 *
 * The same suite runs twice: against the macOS OS alias when one exists, and
 * against a symlink this file plants above the home (the issue's
 * `~/work -> /Volumes/work` shape), so Linux CI exercises the predicate too.
 *
 * The 3 negative cases mirror the issue report's "must keep failing" set:
 *  1. a symlink planted INSIDE the anchored tree is still refused,
 *  2. a path that only looks anchored (canonical escapes the anchor) is refused,
 *  3. atomicWriteTrustedFile still refuses to publish through a planted link.
 * Cross cases pin the rest of the #1609 surface: a link inside the anchor
 * whose target is also inside is refused (no cross-workspace redirect), and a
 * link outside the anchor reached around it into the tree is refused.
 */

/** Refusals shared by a symlinked final component and a traversed ancestor. */
const UNTRUSTED =
  /must not traverse a symlinked or aliased ancestor|must be a real directory and must not be a symlink/;

const scratch = realpathSync(tmpdir());

const OUTSIDE_PREFIX = "ft-anchor-outside-";

function anchorSuite(kind: string, aliasedRoot: string, canonicalRoot: string): void {
  describe(`${kind}: trusted workspace paths under an aliased anchor (#2449 Half A)`, () => {
    let home: string;
    let outsideDirs: string[];

    /**
     * vitest.setup.ts pins TMPDIR to a canonical spelling so ordinary fixtures
     * never cross a symlink. This suite crosses one ON PURPOSE: the home is
     * created under the aliased root, so `FIRST_TREE_HOME` carries the alias
     * exactly as an operator's `FIRST_TREE_HOME=/tmp/ft` would.
     */
    beforeEach(() => {
      home = mkdtempSync(join(aliasedRoot, "ft-anchor-home-"));
      outsideDirs = [];
      vi.stubEnv("FIRST_TREE_HOME", home);
    });

    afterEach(() => {
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
      for (const dir of outsideDirs) rmSync(dir, { recursive: true, force: true });
    });

    /** A directory outside the anchor, for escape targets. */
    function outsideDir(): string {
      const dir = mkdtempSync(join(scratch, OUTSIDE_PREFIX));
      outsideDirs.push(dir);
      return dir;
    }

    /** The alias spelling of a path that lives under the canonical root. */
    function aliased(path: string): string {
      const canonical = realpathSync(path);
      return join(aliasedRoot, canonical.slice(canonicalRoot.length + 1));
    }

    it("accepts a workspace under an aliased FIRST_TREE_HOME (red → green)", () => {
      // The home path's realpath differs from its spelling — the exact shape
      // the old predicate refused. Prove the alias is live before asserting.
      expect(realpathSync(home)).not.toBe(home);
      const workspace = join(home, "data", "workspaces", "agent-a");

      expect(() => ensureTrustedWorkspaceRoot(workspace)).not.toThrow();
      expect(realpathSync(workspace)).toBe(join(realpathSync(home), "data", "workspaces", "agent-a"));
      expect(requireTrustedDirectory(workspace, "Agent workspace root")).toBe(realpathSync(workspace));
    });

    it("bootstraps first use when the aliased home leaf does not exist yet", () => {
      // First-use shape: FIRST_TREE_HOME is spelled through the alias and the
      // leaf itself has never been created — no mkdtemp fixture this time.
      // The deepest existing ancestor is the OS alias, so the bootstrap must
      // create the whole anchored tree from the alias's canonical spelling.
      const freshHome = join(aliasedRoot, `ft-anchor-fresh-first-use-${randomBytes(4).toString("hex")}`);
      outsideDirs.push(freshHome);
      expect(existsSync(freshHome)).toBe(false);
      vi.stubEnv("FIRST_TREE_HOME", freshHome);
      const workspace = join(freshHome, "data", "workspaces", "agent-first-use");

      expect(() => ensureTrustedWorkspaceRoot(workspace)).not.toThrow();
      expect(realpathSync(workspace)).toBe(join(realpathSync(freshHome), "data", "workspaces", "agent-first-use"));
      // Once the anchored tree exists, the strict predicate applies again.
      expect(requireTrustedDirectory(workspace, "Agent workspace root")).toBe(realpathSync(workspace));
    });

    it("keeps refusing a first-use home leaf spelled as a planted link", () => {
      // Same first-use shape, but the home leaf is itself a planted link. The
      // home is pointed at that link, so the helper is reached; its anchor
      // canonicalizes onto the link target, no verified ancestor strictly
      // above the anchor remains, and the original refusal is rethrown
      // without creating anything under the link target.
      const outside = outsideDir();
      const freshHome = join(aliasedRoot, `ft-anchor-fresh-linked-${randomBytes(4).toString("hex")}`);
      symlinkSync(outside, freshHome);
      vi.stubEnv("FIRST_TREE_HOME", freshHome);
      try {
        const workspace = join(freshHome, "data", "workspaces", "agent-first-use");

        expect(() => ensureTrustedWorkspaceRoot(workspace)).toThrow(UNTRUSTED);
        expect(existsSync(join(outside, "data"))).toBe(false);
      } finally {
        unlinkSync(freshHome);
      }
    });

    it("accepts a nested publication write under the aliased home (red → green)", () => {
      const workspace = join(home, "data", "workspaces", "agent-b");
      ensureTrustedWorkspaceRoot(workspace);
      // Mirrors acquireAgentHome → ensureWorkspaceRuntimeDir → publication.
      const runtimeDir = join(workspace, ".first-tree-workspace");
      mkdirSync(runtimeDir, { mode: 0o700 });

      expect(() => atomicWriteTrustedFile(join(runtimeDir, "AGENTS.md"), "# briefing\n")).not.toThrow();
      expect(existsSync(join(realpathSync(workspace), ".first-tree-workspace", "AGENTS.md"))).toBe(true);
    });

    it("accepts an aliased ANCESTOR above an existing workspace root (red → green)", () => {
      const canonicalWorkspace = join(realpathSync(home), "data", "workspaces", "agent-c");
      mkdirSync(canonicalWorkspace, { recursive: true });

      expect(() => requireTrustedDirectory(aliased(canonicalWorkspace), "Agent workspace root")).not.toThrow();
    });

    it("keeps refusing a symlink planted INSIDE the anchored tree", () => {
      const workspaces = join(home, "workspaces");
      mkdirSync(join(workspaces, "real"), { recursive: true });
      symlinkSync(join(workspaces, "real"), join(workspaces, "linked"));

      expect(() => ensureTrustedWorkspaceRoot(join(workspaces, "linked", "workspace"))).toThrow(UNTRUSTED);
      expect(existsSync(join(workspaces, "real", "workspace"))).toBe(false);
    });

    it("keeps refusing a path whose canonical form escapes the anchor", () => {
      const outside = outsideDir();
      mkdirSync(join(outside, "deep", "workspace"), { recursive: true });
      const workspaces = join(home, "workspaces");
      mkdirSync(workspaces, { recursive: true });
      symlinkSync(outside, join(workspaces, "escape"));

      // Reaches the containment branch: the final component is a real dir,
      // but its canonical location is outside the anchor.
      expect(() =>
        requireTrustedDirectory(join(workspaces, "escape", "deep", "workspace"), "Agent workspace root"),
      ).toThrow(/must not traverse a symlinked or aliased ancestor/);
      expect(() => ensureTrustedWorkspaceRoot(join(workspaces, "escape", "payload"))).toThrow(UNTRUSTED);
      expect(existsSync(join(outside, "payload"))).toBe(false);
    });

    it("keeps atomicWriteTrustedFile refusing to publish through a planted link", () => {
      const outside = outsideDir();
      const workspace = join(home, "data", "workspaces", "agent-d");
      mkdirSync(workspace, { recursive: true });
      symlinkSync(outside, join(workspace, ".first-tree-workspace"));

      expect(() =>
        atomicWriteTrustedFile(join(workspace, ".first-tree-workspace", "AGENTS.md"), "# briefing\n"),
      ).toThrow(UNTRUSTED);
      expect(existsSync(join(outside, "AGENTS.md"))).toBe(false);
    });

    it("cross case: a link below the anchor pointing back INTO the anchor is refused", () => {
      const victim = join(home, "data", "victim");
      mkdirSync(join(victim, "ws"), { recursive: true });
      const workspaces = join(home, "workspaces");
      mkdirSync(workspaces, { recursive: true });
      // Target is inside the anchor, so the containment check alone would let
      // it through — the per-component lstat walk is what refuses it.
      symlinkSync(victim, join(workspaces, "hop"));

      expect(() => requireTrustedDirectory(join(workspaces, "hop", "ws"), "Agent workspace root")).toThrow(
        /must not traverse a symlinked or aliased ancestor/,
      );
      expect(() => ensureTrustedWorkspaceRoot(join(workspaces, "hop", "fresh"))).toThrow(UNTRUSTED);
      expect(existsSync(join(victim, "fresh"))).toBe(false);
    });

    it("cross case: a link below the anchor pointing OUTSIDE and back in is refused", () => {
      // The report's reverse cross shape: `<home>/…/agent-a/hop -> /tmp`,
      // then the suffix after it spells the home again. The final realpath
      // lands back inside the anchor at another agent's root, so the
      // containment check alone would accept it; the link's source side
      // (its canonical parent is inside the anchor) is what refuses it.
      vi.stubEnv("FIRST_TREE_HOME", home);
      const workspaces = join(home, "data", "workspaces");
      mkdirSync(join(workspaces, "agent-a"), { recursive: true });
      mkdirSync(join(workspaces, "agent-b"), { recursive: true });
      symlinkSync(aliasedRoot, join(workspaces, "agent-a", "hop"));
      const viaHop = join(
        workspaces,
        "agent-a",
        "hop",
        ...home.slice(aliasedRoot.length + 1).split("/"),
        "data",
        "workspaces",
        "agent-b",
      );

      expect(realpathSync(viaHop)).toBe(join(realpathSync(home), "data", "workspaces", "agent-b"));
      expect(() => requireTrustedDirectory(viaHop, "Agent workspace root")).toThrow(
        /must not traverse a symlinked or aliased ancestor/,
      );
      expect(() => ensureTrustedWorkspaceRoot(viaHop)).toThrow(UNTRUSTED);
    });

    it("cross case: a link OUTSIDE the anchor reached around into it is refused", () => {
      const workspace = join(home, "data", "workspaces", "agent-f");
      mkdirSync(join(workspace, "sub"), { recursive: true });
      const outside = outsideDir();
      symlinkSync(workspace, join(outside, "into"));

      expect(() => requireTrustedDirectory(join(outside, "into", "sub"), "Agent workspace root")).toThrow(
        /must not traverse a symlinked or aliased ancestor/,
      );
    });

    it("accepts both spellings of the same workspace once it exists", () => {
      const workspace = join(home, "data", "workspaces", "agent-e");
      ensureTrustedWorkspaceRoot(workspace);

      expect(() => requireTrustedDirectory(workspace, "Agent workspace root")).not.toThrow();
      expect(() => requireTrustedDirectory(aliased(workspace), "Agent workspace root")).not.toThrow();
    });

    it("acquires the agent home and takes the publication lock through the alias", async () => {
      // Real callers from the issue: workspace.ts and context-source.ts.
      const workspace = acquireAgentHome(join(home, "data", "workspaces", "agent-g"));
      expect(existsSync(join(realpathSync(workspace), ".first-tree-workspace"))).toBe(true);

      await expect(withSourcePublicationLock(workspace, async () => "ok")).resolves.toBe("ok");
    });
  });
}

const OS_ALIASES = [
  ["/tmp", "/private/tmp"],
  ["/var", "/private/var"],
] as const;

/** The first OS alias that is live on this platform (macOS), if any. */
const osAlias = OS_ALIASES.map(([alias, real]) => ({ alias, real })).find(({ alias, real }) => {
  try {
    return lstatSync(alias).isSymbolicLink() && realpathSync(alias) === real;
  } catch {
    return false;
  }
});

if (osAlias) anchorSuite(`OS alias ${osAlias.alias}`, osAlias.alias, osAlias.real);

// Platform-independent twin of the OS-alias suite: a symlink above the home,
// the issue's `~/work -> /Volumes/work` shape. Runs on Linux CI too.
describe("planted symlink above the home", () => {
  const real = mkdtempSync(join(scratch, "ft-anchor-real-"));
  const link = `${real}-link`;
  symlinkSync(real, link, "junction");

  afterAll(() => {
    unlinkSync(link);
    rmSync(real, { recursive: true, force: true });
  });

  anchorSuite("symlinked parent", link, real);
});

/**
 * A link whose target is the filesystem root has no canonical spelling of its
 * own above the anchor: `canonical + sep` becomes `"//"`, which never prefixes
 * a real anchor, so the root has to count as "above" explicitly — the same way
 * `canonicalAboveAnchor` already treats it (#2485 round 4).
 */
describe("planted symlink to the filesystem root", () => {
  // Running as root would actually create the tree under "/", so the failure
  // this case pins (an OS error instead of a trust refusal) cannot be
  // exercised safely there.
  it.skipIf(process.getuid?.() === 0)("does not refuse a root alias above the home", () => {
    const rootAlias = join(scratch, `ft-anchor-root-alias-${randomBytes(4).toString("hex")}`);
    symlinkSync("/", rootAlias);
    const freshHome = join(rootAlias, `ft-anchor-root-home-${randomBytes(4).toString("hex")}`);
    vi.stubEnv("FIRST_TREE_HOME", freshHome);
    try {
      expect(realpathSync(rootAlias)).toBe("/");
      const workspace = join(freshHome, "data", "workspaces", "agent-root");

      let message = "";
      let code: unknown;
      try {
        ensureTrustedWorkspaceRoot(workspace);
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
        code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
      }

      // The spelling is trusted, so creation proceeds to mkdir and fails only
      // because the OS does not let this process write under "/" (EROFS on
      // macOS, EACCES on Linux CI) — never as a trust rejection.
      expect(message).not.toMatch(UNTRUSTED);
      expect(String(code)).toMatch(/^(EACCES|EPERM|EROFS)$/);
    } finally {
      vi.unstubAllEnvs();
      unlinkSync(rootAlias);
    }
  });
});
