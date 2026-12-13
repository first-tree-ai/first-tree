import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  atomicWriteTrustedFile,
  ensureTrustedWorkspaceRoot,
  requireTrustedDirectory,
} from "../runtime/trusted-workspace-paths.js";

/**
 * first-tree#2449 Half A: `FIRST_TREE_HOME` spelled through an OS alias
 * (`/tmp` vs `/private/tmp`, `/var/folders/…` vs `/private/var/…`) used to be
 * refused outright by the strict `realpath === resolve` predicate. The fix
 * anchors the comparison at the daemon-owned state root
 * (`<FIRST_TREE_HOME>/data`): above the anchor, realpath may differ (OS
 * aliases); below it, every symlink escape must still be refused.
 *
 * The 3 negative cases mirror the issue report's "must keep failing" set:
 *  1. a symlink planted INSIDE the anchored tree is still refused,
 *  2. a path that only looks anchored (canonical escapes the anchor) is refused,
 *  3. atomicWriteTrustedFile still refuses to traverse a planted link.
 * Plus a cross case: alias normalization must not let an aliased parent carry
 * an escaping symlink past the check.
 */
describe("trusted workspace paths under an aliased anchor (#2449 Half A)", () => {
  let home: string;
  let originalHome: string | undefined;

  beforeEach(() => {
    originalHome = process.env.FIRST_TREE_HOME;
    // vitest.setup.ts pins TMPDIR to the canonical /private/var spelling so
    // ordinary fixtures don't accidentally exercise the alias path. This
    // file tests the alias path ON PURPOSE: build the home under an aliased
    // prefix (/tmp → /private/tmp on macOS; fallback /var → /private/var).
    // The env var FIRST_TREE_HOME then carries the alias exactly as an
    // operator's `FIRST_TREE_HOME=/tmp/ft` would.
    const aliasRoot = existsSync("/tmp") && realpathSync("/tmp") === "/private/tmp" ? "/tmp" : "/var";
    home = mkdtempSync(join(aliasRoot, "ft-alias-anchor-"));
    mkdirSync(join(home, "data"), { recursive: true });
    vi.stubEnv("FIRST_TREE_HOME", home);
  });

  afterEach(() => {
    if (originalHome === undefined) delete process.env.FIRST_TREE_HOME;
    else process.env.FIRST_TREE_HOME = originalHome;
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  /** The same directory spelled through an alias when one exists. */
  function aliased(path: string): string {
    const canonical = realpathSync(path);
    for (const [alias, real] of [
      ["/tmp", "/private/tmp"],
      ["/var", "/private/var"],
    ] as const) {
      if (canonical === real || canonical.startsWith(`${real}/`)) {
        return join(alias, canonical.slice(real.length + 1));
      }
    }
    // No alias on this platform — exercise the same code path via the real
    // spelling; the red→green cases still validate the anchor logic itself.
    return canonical;
  }

  it("accepts a workspace under an aliased FIRST_TREE_HOME (red → green)", () => {
    const workspace = join(aliased(home), "workspaces", "agent-a");
    // On macOS this path's realpath differs from its literal spelling —
    // the exact shape the old predicate refused. Prove the alias is live
    // before asserting the acceptance (else the case is vacuous).
    expect(realpathSync(home)).not.toBe(home);
    expect(() => ensureTrustedWorkspaceRoot(workspace)).not.toThrow();
    // The tree was created (canonical form on disk) and the workspace is
    // accepted when spelled through the alias again.
    expect(existsSync(join(realpathSync(workspace)))).toBe(true);
    expect(requireTrustedDirectory(workspace, "Agent workspace root")).toBe(realpathSync(workspace));
  });

  it("accepts a nested publication write under the aliased home (red → green)", () => {
    const workspace = join(aliased(home), "workspaces", "agent-b");
    ensureTrustedWorkspaceRoot(workspace);
    // The runtime dir mirrors acquireAgentHome → ensureWorkspaceRuntimeDir:
    // trusted root first, then a marker dir created under it, then a
    // trusted-file publication through the canonical parent.
    const runtimeDir = join(workspace, ".first-tree-workspace");
    mkdirSync(runtimeDir, { mode: 0o700 });
    expect(() => atomicWriteTrustedFile(join(runtimeDir, "AGENTS.md"), "# briefing\n")).not.toThrow();
    expect(existsSync(join(runtimeDir, "AGENTS.md"))).toBe(true);
  });

  it("accepts an aliased ANCESTOR above an existing workspace root (red → green)", () => {
    const canonicalWorkspace = join(home, "workspaces", "agent-c");
    mkdirSync(canonicalWorkspace, { recursive: true });
    // Spelling only the ancestor portion through the alias.
    expect(() => requireTrustedDirectory(aliased(canonicalWorkspace), "Agent workspace root")).not.toThrow();
  });

  it("keeps refusing a symlink planted INSIDE the anchored tree", () => {
    const workspaces = join(home, "workspaces");
    mkdirSync(join(workspaces, "real"), { recursive: true });
    symlinkSync(join(workspaces, "real"), join(workspaces, "linked"));
    const escaped = join(aliased(workspaces), "linked", "workspace");

    // The planted link's own component fails the lstat check ("must be a
    // real directory") — a stronger refusal than the ancestor comparison,
    // and the escape never lands on disk either way.
    expect(() => ensureTrustedWorkspaceRoot(escaped)).toThrow(
      /must not traverse a symlinked or aliased ancestor|must be a real directory and must not be a symlink/,
    );
    expect(existsSync(join(workspaces, "real", "workspace"))).toBe(false);
  });

  it("keeps refusing a path that only LOOKS anchored: alias spelling with a canonical outside the anchor", () => {
    // An aliased prefix pointing OUTSIDE the anchored tree: a directory
    // whose literal spelling passes under the anchor string but whose
    // canonical form escapes the anchor (symlinked middle component).
    const outside = mkdtempSync(join(realpathSync(tmpdir()), "ft-alias-outside-"));
    try {
      const workspaces = join(home, "workspaces");
      mkdirSync(workspaces, { recursive: true });
      symlinkSync(outside, join(workspaces, "escape"));
      const planted = join(aliased(workspaces), "escape", "payload");

      expect(() => ensureTrustedWorkspaceRoot(planted)).toThrow(
        /must not traverse a symlinked or aliased ancestor|must be a real directory/,
      );
      expect(existsSync(join(outside, "payload"))).toBe(false);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("keeps atomicWriteTrustedFile refusing to publish through a planted link", () => {
    const outside = mkdtempSync(join(realpathSync(tmpdir()), "ft-alias-brief-"));
    try {
      const workspace = join(home, "workspaces", "agent-d");
      mkdirSync(workspace, { recursive: true });
      symlinkSync(outside, join(workspace, ".first-tree-workspace"));
      const runtimeDir = join(aliased(workspace), ".first-tree-workspace");

      expect(() => atomicWriteTrustedFile(join(runtimeDir, "AGENTS.md"), "# briefing\n")).toThrow(
        /must not traverse a symlinked or aliased ancestor|must be a real directory/,
      );
      expect(existsSync(join(outside, "AGENTS.md"))).toBe(false);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("cross case: alias normalization does not carry an escaping symlink past the anchor check", () => {
    // The subtle combination: the workspace is spelled through the OS alias
    // AND contains a symlinked component. Normalizing the alias must not
    // also swallow the escaping symlink — the canonical form must land
    // outside the anchor and be refused.
    const outside = mkdtempSync(join(realpathSync(tmpdir()), "ft-alias-cross-"));
    try {
      const workspaces = join(home, "workspaces");
      mkdirSync(workspaces, { recursive: true });
      symlinkSync(outside, join(workspaces, "hop"));
      // Alias spelling of an alias-traversing, symlink-carrying path.
      const planted = join(aliased(workspaces), "hop", "deep", "workspace");

      expect(() => ensureTrustedWorkspaceRoot(planted)).toThrow(
        /must not traverse a symlinked or aliased ancestor|must be a real directory/,
      );
      expect(existsSync(join(outside, "deep"))).toBe(false);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("cross case: alias above the anchor plus a symlink BELOW the anchor is still refused", () => {
    const workspaces = join(home, "workspaces");
    mkdirSync(join(workspaces, "inside"), { recursive: true });
    symlinkSync(join(workspaces, "inside"), join(workspaces, "inside-link"));
    // Path traverses the OS alias first, then a symlink INSIDE the anchored
    // tree. The alias is fine; the symlink's own component still fails lstat.
    const planted = join(aliased(workspaces), "inside-link", "workspace");
    expect(() => ensureTrustedWorkspaceRoot(planted)).toThrow(
      /must not traverse a symlinked or aliased ancestor|must be a real directory and must not be a symlink/,
    );
  });

  it("anchors at the canonical data dir even when the anchor itself is aliased", () => {
    // The anchor path is spelled through /tmp but resolved canonically:
    // FIRST_TREE_HOME=/tmp/... (aliased) must still anchor workspaces
    // created under the same tree spelled the real way.
    const viaAlias = join(aliased(home), "workspaces", "agent-e");
    ensureTrustedWorkspaceRoot(viaAlias);
    // Now the same tree spelled canonically must also be accepted — both
    // spellings canonicalize to the same anchor-relative location.
    const viaReal = join(home, "workspaces", "agent-e");
    expect(() => requireTrustedDirectory(viaReal, "Agent workspace root")).not.toThrow();
  });
});
