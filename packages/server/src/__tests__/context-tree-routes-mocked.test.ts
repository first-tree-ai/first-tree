import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { contextTreeRepoName } from "../services/context-tree/repo-provisioner.js";

// The repo name carries a per-organization discriminator. Derive the expected
// names from the real rule so these route tests keep asserting error mapping
// rather than a stale copy of the naming rule.
const ORG_ID = "org-test";
const REPO_NAME = contextTreeRepoName("Acme", ORG_ID);
const RESEARCH_REPO_NAME = contextTreeRepoName("Acme Research Team", ORG_ID);

type RouteMocks = Awaited<ReturnType<typeof setupRoute>>;

async function setupRoute() {
  vi.resetModules();

  const scope = {
    userId: "user-test",
    organizationId: ORG_ID,
    memberId: "member-test",
    role: "admin",
    humanAgentId: "human-test",
  };
  const installation = {
    installationId: 123456,
    accountLogin: "acme",
    accountType: "Organization",
    suspendedAt: null,
  };
  const repo = {
    ownerLogin: "acme",
    name: REPO_NAME,
    fullName: `acme/${REPO_NAME}`,
    cloneUrl: `https://github.com/acme/${REPO_NAME}.git`,
    htmlUrl: `https://github.com/acme/${REPO_NAME}`,
  };

  class ContextTreeRepoProvisionError extends Error {
    constructor(
      public readonly statusCode: number,
      public readonly code: string,
      message: string,
    ) {
      super(message);
      this.name = "ContextTreeRepoProvisionError";
    }
  }

  class GithubAppApiError extends Error {
    constructor(
      public readonly status: number,
      message = "GitHub API error",
    ) {
      super(message);
      this.name = "GithubAppApiError";
    }
  }

  class GithubUserTokenError extends Error {
    constructor(
      public readonly statusCode: 403 | 503,
      message: string,
      public readonly code?: string,
      public readonly cause?: unknown,
    ) {
      super(message);
      this.name = "GithubUserTokenError";
    }
  }

  class ContextTreeWritePreflightError extends Error {
    constructor(
      public readonly code: string,
      public readonly statusCode: 403 | 409,
      message: string,
    ) {
      super(message);
      this.name = "ContextTreeWritePreflightError";
    }
  }

  const requireOrgAdmin = vi.fn().mockResolvedValue(scope);
  const requireOrgMembership = vi.fn().mockResolvedValue(scope);
  const findInstallationByOrg = vi.fn().mockResolvedValue(installation);
  const mintContextTreeInstallationToken = vi.fn().mockResolvedValue({
    ok: true,
    token: "ghs_test",
    permissions: { administration: "write", contents: "write", workflows: "write" },
  });
  const ensureInstallationOwnedContextTreeRepo = vi.fn().mockResolvedValue(repo);
  const getFreshGithubUserToken = vi.fn();
  const getRepoFileWithToken = vi.fn().mockResolvedValue({ path: "NODE.md" });
  const createRepoFileWithToken = vi.fn().mockResolvedValue({ content: { path: "NODE.md" } });
  const getOrgContextTreeBinding = vi.fn().mockResolvedValue(null);
  const getOrgContextTreeSettingState = vi.fn().mockResolvedValue({ kind: "unbound", branch: "main" });
  const findOrgBoundToContextTreeRepo = vi.fn().mockResolvedValue(null);
  const getOrgContextTreeRuntime = vi.fn().mockResolvedValue({
    bindingState: "unbound",
    provider: null,
    repo: null,
    branch: "main",
    providerSource: "unknown",
    providerMatchesRepository: true,
    gitlabConnection: null,
    contextReviewer: { enabled: false, agentUuid: null },
  });
  const isOrgContextTreeBindingRuntimeCurrent = vi.fn().mockResolvedValue(true);
  const putInitializedOrgContextTreeBinding = vi
    .fn()
    .mockResolvedValue({ provider: "github", repo: repo.cloneUrl, branch: "main" });
  const getOrganization = vi.fn().mockResolvedValue({ id: scope.organizationId, name: "Acme", displayName: "Acme" });
  const preflightContextTreeWriteAuthority = vi.fn().mockResolvedValue({
    provider: "github",
    binding: { provider: "github", repo: repo.cloneUrl, branch: "main" },
    gitlabInstanceOrigin: null,
    reviewerAgentUuid: "reviewer-current",
    requesterGithubLogin: "writer",
  });

  vi.doMock("../scope/require-org.js", () => ({ requireOrgAdmin, requireOrgMembership }));
  const actualProvisioner = await vi.importActual<typeof import("../services/context-tree/repo-provisioner.js")>(
    "../services/context-tree/repo-provisioner.js",
  );
  vi.doMock("../services/context-tree/repo-provisioner.js", () => ({
    ContextTreeRepoProvisionError,
    // Real derivation: these edge tests assert route error mapping, not repo
    // naming, and a stubbed name would hide a break in the real rule.
    contextTreeRepoName: actualProvisioner.contextTreeRepoName,
    ensureInstallationOwnedContextTreeRepo,
  }));
  vi.doMock("../services/context-tree/write-preflight.js", () => ({
    ContextTreeWritePreflightError,
    preflightContextTreeWriteAuthority,
  }));
  vi.doMock("../services/scm/github/app.js", () => ({
    GithubAppApiError,
    createRepoFileWithToken,
    getRepoFileWithToken,
  }));
  vi.doMock("../services/scm/github/app-installations.js", () => ({ findInstallationByOrg }));
  vi.doMock("../services/scm/github/app-token.js", () => ({ mintContextTreeInstallationToken }));
  vi.doMock("../services/scm/github/user-token.js", () => ({ GithubUserTokenError, getFreshGithubUserToken }));
  vi.doMock("../services/context-tree/settings.js", () => ({
    findOrgBoundToContextTreeRepo,
    getOrgContextTreeBinding,
    getOrgContextTreeSettingState,
    getOrgContextTreeRuntime,
    isOrgContextTreeBindingRuntimeCurrent,
    putInitializedOrgContextTreeBinding,
  }));
  vi.doMock("../services/team/organization.js", () => ({ getOrganization }));

  const { orgContextTreeRoutes } = await import("../api/orgs/context-tree.js");
  const app = Object.assign(Fastify(), {
    db: {},
    config: {
      oauth: { githubApp: {} },
      secrets: { encryptionKey: "test-key" },
      runtime: { presenceCleanupSeconds: 60 },
    },
  });
  let writePreflightDeclaresInheritedRateLimit = false;
  app.addHook("onRoute", (routeOptions) => {
    if (routeOptions.url === "/write-preflight") {
      const { config } = routeOptions;
      writePreflightDeclaresInheritedRateLimit =
        config !== undefined && Reflect.has(config, "rateLimit") && Reflect.get(config, "rateLimit") === undefined;
    }
  });
  await app.register(orgContextTreeRoutes);
  await app.ready();

  return {
    app,
    scope,
    installation,
    repo,
    writePreflightDeclaresInheritedRateLimit,
    classes: {
      ContextTreeRepoProvisionError,
      ContextTreeWritePreflightError,
      GithubAppApiError,
      GithubUserTokenError,
    },
    mocks: {
      requireOrgAdmin,
      requireOrgMembership,
      findInstallationByOrg,
      mintContextTreeInstallationToken,
      ensureInstallationOwnedContextTreeRepo,
      getFreshGithubUserToken,
      getRepoFileWithToken,
      createRepoFileWithToken,
      getOrgContextTreeBinding,
      getOrgContextTreeSettingState,
      getOrgContextTreeRuntime,
      isOrgContextTreeBindingRuntimeCurrent,
      putInitializedOrgContextTreeBinding,
      getOrganization,
      preflightContextTreeWriteAuthority,
    },
  };
}

describe("org context tree routes with mocked service edges", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  async function initialize(ctx: RouteMocks) {
    return ctx.app.inject({ method: "POST", url: "/initialize", payload: {} });
  }

  it("returns no_installation when minting unexpectedly succeeds without an installation row", async () => {
    const ctx = await setupRoute();
    ctx.mocks.findInstallationByOrg.mockResolvedValueOnce(null);

    const res = await initialize(ctx);

    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({
      error: "No GitHub App installation is connected for this team yet.",
      code: "no_installation",
    });
    expect(ctx.mocks.ensureInstallationOwnedContextTreeRepo).not.toHaveBeenCalled();
  });

  it("maps typed repo provision failures to their status and code", async () => {
    const ctx = await setupRoute();
    ctx.mocks.ensureInstallationOwnedContextTreeRepo.mockRejectedValueOnce(
      new ctx.classes.ContextTreeRepoProvisionError(409, "repo_unavailable", "Repo unavailable"),
    );

    const res = await initialize(ctx);

    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: "Repo unavailable", code: "repo_unavailable" });
    expect(ctx.mocks.createRepoFileWithToken).not.toHaveBeenCalled();
  });

  it("maps missing GitHub user token errors before writing repo files", async () => {
    const ctx = await setupRoute();
    ctx.mocks.ensureInstallationOwnedContextTreeRepo.mockRejectedValueOnce(
      new ctx.classes.GithubUserTokenError(503, "Reconnect GitHub"),
    );

    const res = await initialize(ctx);

    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: "Reconnect GitHub", code: "github_user_token_required" });
    expect(ctx.mocks.createRepoFileWithToken).not.toHaveBeenCalled();
  });

  it.each([
    { field: "clone URL", repoOverride: { cloneUrl: "https://user:secret@github.com/acme/tree.git" } },
    { field: "HTML URL", repoOverride: { htmlUrl: "not-a-url" } },
    { field: "HTTP HTML URL", repoOverride: { htmlUrl: "http://github.com/acme/tree" } },
    { field: "credentialed HTML URL", repoOverride: { htmlUrl: "https://user:secret@github.com/acme/tree" } },
    { field: "off-host HTML URL", repoOverride: { htmlUrl: "https://example.com/acme/tree" } },
    { field: "off-host clone URL", repoOverride: { cloneUrl: `https://example.com/acme/${REPO_NAME}.git` } },
    { field: "mismatched clone URL", repoOverride: { cloneUrl: "https://github.com/acme/other-tree.git" } },
    { field: "mismatched HTML URL", repoOverride: { htmlUrl: "https://github.com/acme/other-tree" } },
    { field: "mismatched full name", repoOverride: { fullName: "acme/other-tree" } },
    { field: "mismatched owner", repoOverride: { ownerLogin: "other" } },
    { field: "mismatched name", repoOverride: { name: "other-tree" } },
  ])("maps an invalid provider $field to a fixed upstream error before writing files", async ({ repoOverride }) => {
    const ctx = await setupRoute();
    ctx.mocks.ensureInstallationOwnedContextTreeRepo.mockResolvedValueOnce({ ...ctx.repo, ...repoOverride });

    const res = await initialize(ctx);

    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({
      error: "GitHub returned invalid repository details. Try again in a moment.",
      code: "upstream",
    });
    expect(ctx.mocks.createRepoFileWithToken).not.toHaveBeenCalled();
    expect(ctx.mocks.putInitializedOrgContextTreeBinding).not.toHaveBeenCalled();
  });

  it.each([
    {
      field: "owner",
      repo: {
        ownerLogin: "other",
        name: REPO_NAME,
        fullName: `other/${REPO_NAME}`,
        cloneUrl: `https://github.com/other/${REPO_NAME}.git`,
        htmlUrl: `https://github.com/other/${REPO_NAME}`,
      },
    },
    {
      field: "name",
      repo: {
        ownerLogin: "acme",
        name: "other-context-tree",
        fullName: "acme/other-context-tree",
        cloneUrl: "https://github.com/acme/other-context-tree.git",
        htmlUrl: "https://github.com/acme/other-context-tree",
      },
    },
  ])("rejects a self-consistent provider response for the wrong expected $field", async ({ repo }) => {
    const ctx = await setupRoute();
    ctx.mocks.ensureInstallationOwnedContextTreeRepo.mockResolvedValueOnce(repo);

    const res = await initialize(ctx);

    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({
      error: "GitHub returned invalid repository details. Try again in a moment.",
      code: "upstream",
    });
    expect(ctx.mocks.createRepoFileWithToken).not.toHaveBeenCalled();
    expect(ctx.mocks.putInitializedOrgContextTreeBinding).not.toHaveBeenCalled();
  });

  it("rethrows unexpected provision failures as a server error", async () => {
    const ctx = await setupRoute();
    ctx.mocks.ensureInstallationOwnedContextTreeRepo.mockRejectedValueOnce(new Error("provision exploded"));

    const res = await initialize(ctx);

    expect(res.statusCode).toBe(500);
    expect(res.json<{ error: string }>().error).toBe("Internal Server Error");
  });

  it("reports repo_unavailable when conflict verification loses repository access", async () => {
    const ctx = await setupRoute();
    ctx.mocks.getRepoFileWithToken
      .mockRejectedValueOnce(new ctx.classes.GithubAppApiError(404))
      .mockRejectedValueOnce(new ctx.classes.GithubAppApiError(403));
    ctx.mocks.createRepoFileWithToken.mockRejectedValueOnce(new ctx.classes.GithubAppApiError(409));

    const res = await initialize(ctx);

    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({
      error: `GitHub repo acme/${REPO_NAME} is not accessible to this team's GitHub App installation.`,
      code: "repo_unavailable",
    });
    expect(ctx.mocks.getRepoFileWithToken).toHaveBeenCalledTimes(2);
  });

  it("maps root node verification failures to an upstream initialize error", async () => {
    const ctx = await setupRoute();
    ctx.mocks.getRepoFileWithToken.mockRejectedValueOnce(new Error("github timeout"));

    const res = await initialize(ctx);

    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({
      error: "Couldn't verify the Context Tree root node. Try again in a moment.",
      code: "upstream",
    });
    expect(ctx.mocks.createRepoFileWithToken).not.toHaveBeenCalled();
    expect(ctx.mocks.putInitializedOrgContextTreeBinding).not.toHaveBeenCalled();
  });

  it("maps unexpected root node create failures to an upstream initialize error", async () => {
    const ctx = await setupRoute();
    ctx.mocks.getRepoFileWithToken.mockRejectedValueOnce(new ctx.classes.GithubAppApiError(404));
    ctx.mocks.createRepoFileWithToken.mockRejectedValueOnce(new Error("create root exploded"));

    const res = await initialize(ctx);

    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({
      error: "Couldn't initialize the Context Tree root node. Try again in a moment.",
      code: "upstream",
    });
    expect(ctx.mocks.putInitializedOrgContextTreeBinding).not.toHaveBeenCalled();
  });

  it("maps workflow verification failures after root success", async () => {
    const ctx = await setupRoute();
    ctx.mocks.getRepoFileWithToken
      .mockResolvedValueOnce({ path: "NODE.md" })
      .mockRejectedValueOnce(new Error("github timeout"));

    const res = await initialize(ctx);

    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({
      error: "Couldn't verify the Context Tree validation workflow. Try again in a moment.",
      code: "upstream",
    });
    expect(ctx.mocks.putInitializedOrgContextTreeBinding).not.toHaveBeenCalled();
  });

  it("maps unexpected workflow create failures to an upstream initialize error", async () => {
    const ctx = await setupRoute();
    ctx.mocks.getRepoFileWithToken
      .mockResolvedValueOnce({ path: "NODE.md" })
      .mockRejectedValueOnce(new ctx.classes.GithubAppApiError(404));
    ctx.mocks.createRepoFileWithToken.mockRejectedValueOnce(new Error("create workflow exploded"));

    const res = await initialize(ctx);

    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({
      error: "Couldn't initialize the Context Tree validation workflow. Try again in a moment.",
      code: "upstream",
    });
    expect(ctx.mocks.putInitializedOrgContextTreeBinding).not.toHaveBeenCalled();
  });

  it("maps workflow conflict verification failures to the existing-file upstream error", async () => {
    const ctx = await setupRoute();
    ctx.mocks.getRepoFileWithToken
      .mockResolvedValueOnce({ path: "NODE.md" })
      .mockRejectedValueOnce(new ctx.classes.GithubAppApiError(404))
      .mockRejectedValueOnce(new Error("github timeout"));
    ctx.mocks.createRepoFileWithToken.mockRejectedValueOnce(new ctx.classes.GithubAppApiError(422));

    const res = await initialize(ctx);

    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({
      error: "Couldn't verify the existing Context Tree validation workflow. Try again in a moment.",
      code: "upstream",
    });
    expect(ctx.mocks.getRepoFileWithToken).toHaveBeenCalledTimes(3);
    expect(ctx.mocks.putInitializedOrgContextTreeBinding).not.toHaveBeenCalled();
  });

  it("initializes missing root and workflow files before saving the org setting", async () => {
    const ctx = await setupRoute();
    const expectedRepo = {
      ...ctx.repo,
      name: RESEARCH_REPO_NAME,
      fullName: `acme/${RESEARCH_REPO_NAME}`,
      cloneUrl: `https://github.com/acme/${RESEARCH_REPO_NAME}.git`,
      htmlUrl: `https://github.com/acme/${RESEARCH_REPO_NAME}`,
    };
    ctx.mocks.getOrganization.mockResolvedValueOnce({
      id: ctx.scope.organizationId,
      name: "fallback-name",
      displayName: "  Àcme   Research Team  ",
    });
    ctx.mocks.ensureInstallationOwnedContextTreeRepo.mockResolvedValueOnce(expectedRepo);
    ctx.mocks.putInitializedOrgContextTreeBinding.mockResolvedValueOnce({
      provider: "github",
      repo: expectedRepo.cloneUrl,
      branch: "main",
    });
    ctx.mocks.getRepoFileWithToken
      .mockRejectedValueOnce(new ctx.classes.GithubAppApiError(404))
      .mockRejectedValueOnce(new ctx.classes.GithubAppApiError(404));

    const res = await initialize(ctx);

    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      repo: expectedRepo.cloneUrl,
      htmlUrl: expectedRepo.htmlUrl,
      branch: "main",
      nodePath: "NODE.md",
    });
    expect(ctx.mocks.ensureInstallationOwnedContextTreeRepo).toHaveBeenCalledWith(
      expect.objectContaining({ repoName: RESEARCH_REPO_NAME, teamName: "Àcme Research Team" }),
    );
    expect(ctx.mocks.createRepoFileWithToken).toHaveBeenCalledTimes(2);
    expect(ctx.mocks.createRepoFileWithToken).toHaveBeenNthCalledWith(
      1,
      "ghs_test",
      expect.objectContaining({
        path: "NODE.md",
        message: "Initialize Context Tree root node",
      }),
    );
    expect(ctx.mocks.createRepoFileWithToken).toHaveBeenNthCalledWith(
      2,
      "ghs_test",
      expect.objectContaining({
        path: ".github/workflows/validate-tree.yml",
        message: "Initialize Context Tree validation workflow",
      }),
    );
    expect(ctx.mocks.putInitializedOrgContextTreeBinding).toHaveBeenCalledWith(
      ctx.app.db,
      ctx.scope.organizationId,
      { provider: "github", repo: expectedRepo.cloneUrl, branch: "main" },
      { expectedUnboundBranch: "main", updatedBy: ctx.scope.userId },
    );
  });
});
