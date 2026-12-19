import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FirstTreeHubSDK } from "../cloud/sdk.js";
import {
  applyContextSourceToHandlerConfig,
  classifyAgentContextTreeInfo,
  contextSourceFromHandlerConfig,
  contextSourceKey,
  effectiveContextSourceKind,
  isAuthoritativeNone,
  preparationCoordinatesFromSource,
  remoteGitAttributionFromSource,
  resolveAgentContextSource,
} from "../runtime/context-source.js";

const configMocks = vi.hoisted(() => ({ repository: null as string | null }));

vi.mock("@first-tree/shared/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@first-tree/shared/config")>();
  return { ...actual, readContextTreeRepository: () => configMocks.repository };
});

const workspaces: string[] = [];

beforeEach(() => {
  configMocks.repository = null;
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const workspace of workspaces.splice(0)) rmSync(workspace, { recursive: true, force: true });
});

function workspace(): string {
  const path = mkdtempSync(join(realpathSync(tmpdir()), "ft-context-source-"));
  workspaces.push(path);
  return path;
}

function sdk(config: unknown): FirstTreeHubSDK {
  return { getAgentContextTreeConfig: vi.fn(async () => config) } as unknown as FirstTreeHubSDK;
}

describe("classifyAgentContextTreeInfo", () => {
  it("fail-closes missing, conflicting, and invalid wire payloads", () => {
    expect(classifyAgentContextTreeInfo({ repo: null, branch: null })).toMatchObject({ status: "unknown" });
    expect(
      classifyAgentContextTreeInfo({ bindingState: "bound", repo: null, branch: "main", provider: null }),
    ).toMatchObject({
      status: "unknown",
    });
    expect(
      classifyAgentContextTreeInfo({
        bindingState: "unbound",
        repo: "git@github.com:acme/tree.git",
        branch: "main",
        provider: null,
      }),
    ).toMatchObject({ status: "unknown" });
    expect(
      classifyAgentContextTreeInfo({ bindingState: "unbound", repo: null, branch: null, provider: null }),
    ).toMatchObject({ status: "unknown" });
    expect(
      classifyAgentContextTreeInfo({ bindingState: "invalid", repo: null, branch: null, provider: null }),
    ).toMatchObject({
      status: "invalid",
    });
    expect(classifyAgentContextTreeInfo({ bindingState: "unbound", repo: null, branch: "main" })).toMatchObject({
      status: "unknown",
    });
    expect(
      classifyAgentContextTreeInfo({
        bindingState: "bound",
        repo: "git@github.com:acme/context-tree.git",
        provider: "github",
      }),
    ).toMatchObject({ status: "unknown" });
    expect(
      classifyAgentContextTreeInfo({ bindingState: "unbound", repo: null, branch: "main", provider: null }),
    ).toMatchObject({
      status: "unbound",
      branch: "main",
    });
    expect(
      classifyAgentContextTreeInfo({
        bindingState: "bound",
        repo: "git@github.com:acme/context-tree.git",
        branch: "main",
        provider: "github",
      }),
    ).toMatchObject({ status: "bound", repoUrl: "git@github.com:acme/context-tree.git", branch: "main" });
    expect(
      classifyAgentContextTreeInfo({
        bindingState: "bound",
        repo: "git@github.com:acme/context-tree.git",
        branch: "main",
        provider: null,
      }),
    ).toMatchObject({ status: "unknown" });
    expect(
      classifyAgentContextTreeInfo({
        bindingState: "bound",
        repo: "git@git.example.invalid:acme/tree.git",
        branch: "main",
        provider: null,
      }),
    ).toMatchObject({ status: "bound", repoUrl: "git@git.example.invalid:acme/tree.git", branch: "main" });
  });
});

describe("resolveAgentContextSource", () => {
  it("safely creates a missing fresh Agent home and resolves an unbound Agent to none", async () => {
    const parent = workspace();
    const root = join(parent, "fresh-agent");
    await expect(
      resolveAgentContextSource(
        sdk({ bindingState: "unbound", repo: null, branch: "main", provider: null }),
        root,
        vi.fn(),
      ),
    ).resolves.toEqual({ kind: "none", reason: "unbound" });
    expect(lstatSync(root).isDirectory()).toBe(true);
    expect(existsSync(join(root, "local-context"))).toBe(false);
  });

  it("maps a GitHub Team binding to external with the normalized repository and branch", async () => {
    const logs: string[] = [];
    for (const repo of [
      "git@github.com:acme/context-tree.git",
      "https://github.com/acme/context-tree.git",
      "ssh://git@github.com/acme/context-tree.git",
    ]) {
      const root = workspace();
      await expect(
        resolveAgentContextSource(
          sdk({ bindingState: "bound", repo, branch: "release/2026-07", provider: "github" }),
          root,
          (msg) => logs.push(msg),
        ),
      ).resolves.toEqual({ kind: "external", repository: "acme/context-tree", ref: "release/2026-07" });
      // The context-tree CLI owns the checkout: nothing lands in the workspace.
      expect(existsSync(join(root, "context-tree"))).toBe(false);
      expect(existsSync(join(root, ".first-tree-workspace", "source-state.json"))).toBe(false);
    }
    expect(logs).toContain("Context source: context-tree CLI for acme/context-tree@release/2026-07 (Team binding)");
  });

  it("maps a GitLab or self-hosted Team binding to none unsupported", async () => {
    const logs: string[] = [];
    await expect(
      resolveAgentContextSource(
        sdk({ bindingState: "bound", repo: "https://gitlab.com/acme/tree.git", branch: "main", provider: "gitlab" }),
        workspace(),
        (msg) => logs.push(msg),
      ),
    ).resolves.toEqual({ kind: "none", reason: "unsupported" });
    await expect(
      resolveAgentContextSource(
        sdk({ bindingState: "bound", repo: "git@git.example.invalid:acme/tree.git", branch: "main", provider: null }),
        workspace(),
        (msg) => logs.push(msg),
      ),
    ).resolves.toEqual({ kind: "none", reason: "unsupported" });
    expect(logs.every((line) => line.startsWith("Context source unsupported:"))).toBe(true);
  });

  it("lets a machine-wide context_tree.repository win without fetching the Team binding", async () => {
    configMocks.repository = "acme/machine-tree";
    const bound = sdk({
      bindingState: "bound",
      repo: "git@github.com:acme/team-tree.git",
      branch: "main",
      provider: "github",
    });
    await expect(resolveAgentContextSource(bound, workspace(), vi.fn())).resolves.toEqual({
      kind: "external",
      repository: "acme/machine-tree",
      ref: null,
    });
    expect(bound.getAgentContextTreeConfig).not.toHaveBeenCalled();

    const unbound = sdk({ bindingState: "unbound", repo: null, branch: "main", provider: null });
    await expect(resolveAgentContextSource(unbound, workspace(), vi.fn())).resolves.toEqual({
      kind: "external",
      repository: "acme/machine-tree",
      ref: null,
    });
  });

  it("resolves unknown when required Agent wire keys are missing", async () => {
    const root = workspace();
    await expect(
      resolveAgentContextSource(sdk({ bindingState: "unbound", repo: null, branch: "main" }), root, vi.fn()),
    ).resolves.toEqual({ kind: "none", reason: "unknown" });

    await expect(
      resolveAgentContextSource(
        sdk({
          bindingState: "bound",
          repo: "git@github.com:acme/context-tree.git",
          provider: "github",
        }),
        root,
        vi.fn(),
      ),
    ).resolves.toEqual({ kind: "none", reason: "unknown" });
  });

  it("treats SDK schema failure for missing provider or branch as unknown, not unbound", async () => {
    const fetchMock = vi.fn();
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ bindingState: "unbound", repo: null, branch: "main" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            bindingState: "bound",
            repo: "https://github.com/acme/tree.git",
            provider: "github",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);
    const realSdk = new FirstTreeHubSDK({
      serverUrl: "https://first-tree.example/",
      agentId: "agent-1",
      userAgent: "first-tree-test",
      getAccessToken: () => "access-token",
    });

    await expect(resolveAgentContextSource(realSdk, workspace(), vi.fn())).resolves.toEqual({
      kind: "none",
      reason: "unknown",
    });
    await expect(resolveAgentContextSource(realSdk, workspace(), vi.fn())).resolves.toEqual({
      kind: "none",
      reason: "unknown",
    });
  });

  it("fail-closes a symlinked workspace root without writing through it", async () => {
    const parent = workspace();
    const externalWorkspace = join(parent, "external-workspace");
    const linkedWorkspace = join(parent, "linked-agent");
    mkdirSync(externalWorkspace);
    symlinkSync(externalWorkspace, linkedWorkspace);
    await expect(
      resolveAgentContextSource(
        sdk({ bindingState: "unbound", repo: null, branch: "main", provider: null }),
        linkedWorkspace,
        vi.fn(),
      ),
    ).rejects.toThrow(/must not be a symlink/);
    expect(lstatSync(linkedWorkspace).isSymbolicLink()).toBe(true);
  });

  it("does not treat request failure or invalid state as unbound", async () => {
    const root = workspace();
    const failing = {
      getAgentContextTreeConfig: vi.fn(async () => {
        throw new Error("offline");
      }),
    } as unknown as FirstTreeHubSDK;
    await expect(resolveAgentContextSource(failing, root, vi.fn())).resolves.toEqual({
      kind: "none",
      reason: "unknown",
    });
    await expect(
      resolveAgentContextSource(
        sdk({ bindingState: "invalid", repo: null, branch: null, provider: null }),
        root,
        vi.fn(),
      ),
    ).resolves.toEqual({ kind: "none", reason: "invalid" });
  });

  it("never logs raw repository or branch values from an unreadable payload", async () => {
    const logs: string[] = [];
    const invalidRepo = "http://private.example.invalid/secret-tree.git";
    const invalidBranch = "private..branch";
    await expect(
      resolveAgentContextSource(
        sdk({ bindingState: "bound", repo: invalidRepo, branch: "main", provider: null }),
        workspace(),
        (msg) => logs.push(msg),
      ),
    ).resolves.toEqual({ kind: "none", reason: "unknown" });
    await expect(
      resolveAgentContextSource(
        sdk({
          bindingState: "bound",
          repo: "git@github.com:acme/context-tree.git",
          branch: invalidBranch,
          provider: "github",
        }),
        workspace(),
        (msg) => logs.push(msg),
      ),
    ).resolves.toEqual({ kind: "none", reason: "unknown" });
    const failing = {
      getAgentContextTreeConfig: vi.fn(async () => {
        throw new Error(`server returned ${invalidRepo} on ${invalidBranch}`);
      }),
    } as unknown as FirstTreeHubSDK;
    await expect(resolveAgentContextSource(failing, workspace(), (msg) => logs.push(msg))).resolves.toEqual({
      kind: "none",
      reason: "unknown",
    });
    expect(logs.join("\n")).not.toContain(invalidRepo);
    expect(logs.join("\n")).not.toContain(invalidBranch);
  });
});

describe("isAuthoritativeNone", () => {
  it("treats only unbound and unsupported as known answers", () => {
    expect(isAuthoritativeNone("unbound")).toBe(true);
    expect(isAuthoritativeNone("unsupported")).toBe(true);
    expect(isAuthoritativeNone("unknown")).toBe(false);
    expect(isAuthoritativeNone("invalid")).toBe(false);
    expect(isAuthoritativeNone(undefined)).toBe(false);
  });
});

describe("source projections", () => {
  it("projects external sources onto handler config without any tree path", () => {
    const config = applyContextSourceToHandlerConfig(
      {
        workspaceRoot: "/ws",
        runtimeProvider: "codex",
        contextTreePath: "/ws/context-tree",
        contextTreeRepoUrl: "git@github.com:acme/tree.git",
        contextTreeBranch: "main",
      },
      { kind: "external", repository: "acme/tree", ref: "release" },
    );
    expect(config).toMatchObject({
      contextSourceKind: "external",
      contextTreeRepository: "acme/tree",
      contextTreeRef: "release",
      contextTreePath: null,
      contextTreeRepoUrl: null,
      contextTreeBranch: null,
    });
    expect(contextSourceFromHandlerConfig(config)).toEqual({
      kind: "external",
      repository: "acme/tree",
      ref: "release",
    });

    applyContextSourceToHandlerConfig(config, { kind: "none", reason: "unbound" });
    expect(config).toMatchObject({
      contextSourceKind: "none",
      contextTreeRepository: null,
      contextTreeRef: null,
      contextTreePath: null,
    });
  });

  it("keys external sources by repository and ref", () => {
    expect(contextSourceKey({ kind: "external", repository: "acme/tree", ref: null })).not.toBe(
      contextSourceKey({ kind: "external", repository: "acme/tree", ref: "main" }),
    );
    expect(contextSourceKey({ kind: "none", reason: "unbound" })).toBe("none");
  });

  it("carries the repository and ref, or the none reason, into preparation coordinates", () => {
    expect(preparationCoordinatesFromSource({ kind: "external", repository: "acme/tree", ref: "main" })).toEqual({
      kind: "external",
      path: null,
      repoUrl: null,
      branch: null,
      repository: "acme/tree",
      ref: "main",
    });
    expect(preparationCoordinatesFromSource({ kind: "none", reason: "unsupported" })).toEqual({
      kind: "none",
      path: null,
      repoUrl: null,
      branch: null,
      noneReason: "unsupported",
    });
  });

  it("keeps Git attribution empty for every source", () => {
    expect(remoteGitAttributionFromSource({ kind: "external", repository: "acme/tree", ref: "main" })).toEqual({
      contextTreePath: null,
      contextTreeRepoUrl: null,
    });
    expect(remoteGitAttributionFromSource({ kind: "none", reason: "unbound" })).toEqual({
      contextTreePath: null,
      contextTreeRepoUrl: null,
    });
  });
});

describe("contextSourceFromHandlerConfig", () => {
  it("does not construct a fake external source from incomplete discriminators", () => {
    expect(
      contextSourceFromHandlerConfig({
        workspaceRoot: "/ws",
        runtimeProvider: "codex",
        contextSourceKind: "external",
        contextTreeRepository: "",
      }),
    ).toEqual({ kind: "none", reason: "unknown" });
    expect(
      contextSourceFromHandlerConfig({
        workspaceRoot: "/ws",
        runtimeProvider: "codex",
        contextTreePath: "/ws/context-tree",
        contextTreeRepoUrl: "git@github.com:acme/tree.git",
        contextTreeBranch: "main",
      }),
    ).toEqual({ kind: "none", reason: "unknown" });
  });
});

describe("effectiveContextSourceKind", () => {
  it("keeps external only for the providers the external installer supports", () => {
    // The packaged Skills land in the Claude Code and Codex Skill roots.
    for (const provider of ["claude-code", "claude-code-tui", "codex"] as const) {
      expect(effectiveContextSourceKind("external", provider)).toBe("external");
    }
  });

  it("falls back to none for providers it cannot install Skills for", () => {
    // Their Skill roots never receive the packaged `context-tree-*` Skills, so
    // the briefing must not name a tree they cannot reach.
    for (const provider of ["cursor", "grok", "kimi-code", "opencode", "amp", "deepseek-harness", "pi"] as const) {
      expect(effectiveContextSourceKind("external", provider)).toBe("none");
    }
  });

  it("passes none through untouched for every provider", () => {
    for (const provider of ["claude-code", "codex", "cursor", "grok"] as const) {
      expect(effectiveContextSourceKind("none", provider)).toBe("none");
    }
  });
});
