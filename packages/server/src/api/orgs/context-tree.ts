import { createHash } from "node:crypto";
import {
  type ContextTreeActiveBinding,
  contextTreeActiveBindingSchema,
  initializeContextTreeRequestSchema,
  initializeContextTreeResponseSchema,
} from "@first-tree/shared";
import type { FastifyInstance, FastifyReply } from "fastify";
import { ConflictError } from "../../errors.js";
import { requireOrgAdmin } from "../../scope/require-org.js";
import {
  contextTreeRootNode,
  CONTEXT_TREE_ROOT_NODE_PATH as ROOT_NODE_PATH,
  CONTEXT_TREE_VALIDATE_WORKFLOW_CONTENT as VALIDATE_TREE_WORKFLOW_CONTENT,
  CONTEXT_TREE_VALIDATE_WORKFLOW_PATH as VALIDATE_TREE_WORKFLOW_PATH,
} from "../../services/context-tree/bootstrap-files.js";
import {
  ContextTreeRepoProvisionError,
  contextTreeRepoName,
  ensureInstallationOwnedContextTreeRepo,
} from "../../services/context-tree/repo-provisioner.js";
import {
  findOrgBoundToContextTreeRepo,
  getOrgContextTreeSettingState,
  putInitializedOrgContextTreeBinding,
} from "../../services/context-tree/settings.js";
import { createRepoFileWithToken, GithubAppApiError, getRepoFileWithToken } from "../../services/scm/github/app.js";
import { findInstallationByOrg } from "../../services/scm/github/app-installations.js";
import { mintContextTreeInstallationToken } from "../../services/scm/github/app-token.js";
import type { GithubCreatedRepo } from "../../services/scm/github/oauth.js";
import { GithubUserTokenError, getFreshGithubUserToken } from "../../services/scm/github/user-token.js";
import { getOrganization } from "../../services/team/organization.js";

const BRANCH = "main";

export async function orgContextTreeRoutes(app: FastifyInstance): Promise<void> {
  app.post<{ Params: { orgId: string }; Body: unknown }>("/initialize", async (request, reply) => {
    initializeContextTreeRequestSchema.parse(request.body ?? {});
    const scope = await requireOrgAdmin(request, app.db);

    const existing = await getOrgContextTreeSettingState(app.db, scope.organizationId);
    if (existing.kind !== "unbound") {
      throw new ConflictError("Context Tree repo is already configured for this team");
    }

    const installation = await findInstallationByOrg(app.db, scope.organizationId);
    const mint = await mintContextTreeInstallationToken(installation, app.config.oauth?.githubApp);
    if (!mint.ok) {
      return sendMintFailure(reply, mint, scope.organizationId, app);
    }
    if (!installation) {
      return reply.status(503).send({
        error: "No GitHub App installation is connected for this team yet.",
        code: "no_installation",
      });
    }
    if (!hasInitializationPermissions(mint.permissions)) {
      return reply.status(403).send({
        error:
          "The GitHub App installation needs administration: write, contents: write, and workflows: write permissions to initialize a Context Tree repo.",
        code: "installation_permissions_insufficient",
      });
    }

    const org = await getOrganization(app.db, scope.organizationId);
    const teamName = normalizeInlineText(org.displayName) || org.name;
    const repoName = contextTreeRepoName(teamName, scope.organizationId);
    const expectedRepoFingerprint = fingerprintGithubRepository(`${installation.accountLogin}/${repoName}`);

    // Provisioning adopts an existing repo when GitHub reports the name is
    // taken, and adoption is only ever meant to recover this team's own
    // half-created repo. The derived name is per-organization, so another team
    // should not be able to reach this point — but a name is a guess about
    // ownership and the binding table is the fact, so refuse rather than adopt
    // a tree that already belongs to someone else.
    const conflictingOrgId = await findOrgBoundToContextTreeRepo(
      app.db,
      scope.organizationId,
      `https://github.com/${installation.accountLogin}/${repoName}.git`,
    );
    if (conflictingOrgId) {
      app.log.warn(
        {
          event: "context_tree.initialize.repo_owned_by_other_org",
          organizationId: scope.organizationId,
          repoFingerprint: expectedRepoFingerprint,
        },
        "context tree initialize: derived repo already bound to another team",
      );
      return reply.status(409).send({
        error:
          "That GitHub repo is already the Context Tree of another team. Rename this team, or connect an existing repo from Settings → Context Tree.",
        code: "context_tree_repo_owned_by_other_org",
      });
    }
    app.log.info(
      {
        event: "context_tree.initialize.start",
        organizationId: scope.organizationId,
        userId: scope.userId,
        installationId: installation.installationId,
        repoFingerprint: expectedRepoFingerprint,
      },
      "context tree initialize: creating or adopting github repo",
    );

    const refreshConfig = app.config.oauth?.githubApp;
    let repo: GithubCreatedRepo;
    try {
      repo = await ensureInstallationOwnedContextTreeRepo({
        installation,
        installationToken: mint.token,
        repoName,
        teamName,
        getUserToken: () =>
          getFreshGithubUserToken(app.db, scope.userId, app.config.secrets.encryptionKey, refreshConfig),
      });
    } catch (err) {
      if (err instanceof ContextTreeRepoProvisionError) {
        app.log.warn(
          {
            organizationId: scope.organizationId,
            installationId: installation.installationId,
            repoFingerprint: expectedRepoFingerprint,
            errorCode: err.code,
            errorStatus: err.statusCode,
          },
          "context tree initialize: provision repo failed",
        );
        return reply.status(err.statusCode).send({ error: err.message, code: err.code });
      }
      if (err instanceof GithubUserTokenError) {
        app.log.warn(
          {
            organizationId: scope.organizationId,
            userId: scope.userId,
            installationId: installation.installationId,
            errorCode: err.code,
            errorStatus: err.statusCode,
            errorType: err.cause instanceof Error ? err.cause.name : err.name,
          },
          "context tree initialize: github user token unavailable",
        );
        return reply.status(err.statusCode).send({ error: err.message, code: "github_user_token_required" });
      }
      app.log.warn(
        {
          organizationId: scope.organizationId,
          installationId: installation.installationId,
          repoFingerprint: expectedRepoFingerprint,
          errorType: err instanceof Error ? err.name : typeof err,
        },
        "context tree initialize: provision repo failed",
      );
      throw err;
    }

    const initializedBinding = contextTreeActiveBindingSchema.safeParse({
      provider: "github",
      repo: repo.cloneUrl,
      branch: BRANCH,
    });
    const initializedResponse = initializeContextTreeResponseSchema.safeParse({
      repo: repo.cloneUrl,
      htmlUrl: repo.htmlUrl,
      branch: BRANCH,
      nodePath: ROOT_NODE_PATH,
    });
    if (
      !initializedBinding.success ||
      !initializedResponse.success ||
      !matchesExpectedGithubRepository(repo, installation.accountLogin, repoName)
    ) {
      app.log.warn(
        {
          event: "context_tree.initialize.invalid_repo_response",
          organizationId: scope.organizationId,
          userId: scope.userId,
          installationId: installation.installationId,
        },
        "context tree initialize: github returned invalid repository coordinates",
      );
      return reply.status(502).send({
        error: "GitHub returned invalid repository details. Try again in a moment.",
        code: "upstream",
      });
    }
    const repoFingerprint = fingerprintGithubRepository(repo.fullName);

    const nodeContent = contextTreeRootNode(teamName);
    try {
      await ensureRepoFile(mint.token, repo, {
        path: ROOT_NODE_PATH,
        content: nodeContent,
        commitMessage: "Initialize Context Tree root node",
        verifyErrorMessage: "Couldn't verify the Context Tree root node. Try again in a moment.",
        createErrorMessage: "Couldn't initialize the Context Tree root node. Try again in a moment.",
        verifyExistingErrorMessage: "Couldn't verify the existing Context Tree root node. Try again in a moment.",
      });
    } catch (err) {
      if (err instanceof ContextTreeInitializeError) {
        app.log.warn(
          {
            organizationId: scope.organizationId,
            userId: scope.userId,
            repoFingerprint,
            errorCode: err.code,
            errorStatus: err.statusCode,
            nodePath: ROOT_NODE_PATH,
            filePath: ROOT_NODE_PATH,
            code: err.code,
          },
          "context tree initialize: create root node failed",
        );
        return reply.status(err.statusCode).send({ error: err.message, code: err.code });
      }
      app.log.warn(
        {
          organizationId: scope.organizationId,
          userId: scope.userId,
          repoFingerprint,
          errorType: err instanceof Error ? err.name : typeof err,
          nodePath: ROOT_NODE_PATH,
          filePath: ROOT_NODE_PATH,
        },
        "context tree initialize: create root node failed",
      );
      throw err;
    }

    try {
      await ensureRepoFile(mint.token, repo, {
        path: VALIDATE_TREE_WORKFLOW_PATH,
        content: VALIDATE_TREE_WORKFLOW_CONTENT,
        commitMessage: "Initialize Context Tree validation workflow",
        verifyErrorMessage: "Couldn't verify the Context Tree validation workflow. Try again in a moment.",
        createErrorMessage: "Couldn't initialize the Context Tree validation workflow. Try again in a moment.",
        verifyExistingErrorMessage:
          "Couldn't verify the existing Context Tree validation workflow. Try again in a moment.",
      });
    } catch (err) {
      if (err instanceof ContextTreeInitializeError) {
        app.log.warn(
          {
            organizationId: scope.organizationId,
            userId: scope.userId,
            repoFingerprint,
            errorCode: err.code,
            errorStatus: err.statusCode,
            workflowPath: VALIDATE_TREE_WORKFLOW_PATH,
            filePath: VALIDATE_TREE_WORKFLOW_PATH,
            code: err.code,
          },
          "context tree initialize: create validation workflow failed",
        );
        return reply.status(err.statusCode).send({ error: err.message, code: err.code });
      }
      app.log.warn(
        {
          organizationId: scope.organizationId,
          userId: scope.userId,
          repoFingerprint,
          errorType: err instanceof Error ? err.name : typeof err,
          workflowPath: VALIDATE_TREE_WORKFLOW_PATH,
          filePath: VALIDATE_TREE_WORKFLOW_PATH,
        },
        "context tree initialize: create validation workflow failed",
      );
      throw err;
    }

    // Re-resolve the current DB-backed role after the remote repository and
    // files exist. A revoked Admin must not commit the Team binding merely
    // because the request started while they still had authority.
    const finalScope = await requireOrgAdmin(request, app.db);
    let setting: ContextTreeActiveBinding;
    try {
      setting = await putInitializedOrgContextTreeBinding(app.db, finalScope.organizationId, initializedBinding.data, {
        expectedUnboundBranch: existing.branch,
        updatedBy: finalScope.userId,
      });
    } catch (error) {
      if (error instanceof ConflictError) {
        app.log.info(
          {
            event: "context_tree.initialize.binding_conflict",
            organizationId: scope.organizationId,
            userId: scope.userId,
            repoFingerprint,
            sideEffectsCommitted: true,
          },
          "context tree initialize: binding changed before final commit; initialized repo left unbound",
        );
        throw new ConflictError(error.message, {
          "context_tree.initialize.repo_fingerprint": repoFingerprint,
          "context_tree.initialize.side_effects_committed": true,
        });
      }
      throw error;
    }

    app.log.info(
      {
        event: "context_tree.initialize.complete",
        organizationId: scope.organizationId,
        userId: scope.userId,
        repoFingerprint,
        nodePath: ROOT_NODE_PATH,
        workflowPath: VALIDATE_TREE_WORKFLOW_PATH,
      },
      "context tree initialize: saved organization setting",
    );

    return reply.status(201).send({ ...initializedResponse.data, repo: setting.repo });
  });
}

class ContextTreeInitializeError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ContextTreeInitializeError";
  }
}

function sendMintFailure(
  reply: FastifyReply,
  mint: Exclude<Awaited<ReturnType<typeof mintContextTreeInstallationToken>>, { ok: true }>,
  organizationId: string,
  app: FastifyInstance,
) {
  if (mint.reason === "no-installation") {
    return reply
      .status(503)
      .send({ error: "No GitHub App installation is connected for this team yet.", code: "no_installation" });
  }
  if (mint.reason === "suspended") {
    return reply.status(503).send({ error: "This team's GitHub App installation is suspended.", code: "suspended" });
  }
  if (mint.reason === "no-app-config") {
    return reply.status(503).send({ error: "GitHub App is not configured on this server.", code: "not_configured" });
  }
  app.log.warn({ organizationId, detail: mint.detail }, "context tree initialize: installation token mint failed");
  return reply.status(502).send({ error: "Couldn't reach GitHub. Try again in a moment.", code: "upstream" });
}

function hasInitializationPermissions(permissions: Record<string, "read" | "write" | "admin">): boolean {
  return (
    permissions.administration === "write" && permissions.contents === "write" && permissions.workflows === "write"
  );
}

function matchesExpectedGithubRepository(
  repo: GithubCreatedRepo,
  expectedOwner: string,
  expectedName: string,
): boolean {
  const fullName = `${repo.ownerLogin}/${repo.name}`;
  const htmlUrl = `https://github.com/${fullName}`;
  return (
    repo.ownerLogin.toLowerCase() === expectedOwner.toLowerCase() &&
    repo.name.toLowerCase() === expectedName.toLowerCase() &&
    repo.fullName === fullName &&
    repo.htmlUrl === htmlUrl &&
    repo.cloneUrl === `${htmlUrl}.git`
  );
}

function fingerprintGithubRepository(fullName: string): string {
  return createHash("sha256").update(fullName).digest("hex").slice(0, 16);
}

async function ensureRepoFile(
  installationToken: string,
  repo: GithubCreatedRepo,
  input: {
    path: string;
    content: string;
    commitMessage: string;
    verifyErrorMessage: string;
    createErrorMessage: string;
    verifyExistingErrorMessage: string;
  },
): Promise<void> {
  try {
    await getRepoFileWithToken(installationToken, {
      owner: repo.ownerLogin,
      repo: repo.name,
      path: input.path,
      branch: BRANCH,
    });
    return;
  } catch (err) {
    if (err instanceof GithubAppApiError && err.status === 404) {
      // The file does not exist yet; create it below.
    } else if (err instanceof GithubAppApiError && isRepoAccessError(err)) {
      throw repoUnavailableError(repo.ownerLogin, repo.name);
    } else {
      throw mapUpstreamError(err, input.verifyErrorMessage);
    }
  }

  try {
    await createRepoFileWithToken(installationToken, {
      owner: repo.ownerLogin,
      repo: repo.name,
      path: input.path,
      branch: BRANCH,
      message: input.commitMessage,
      contentBase64: Buffer.from(input.content, "utf8").toString("base64"),
    });
  } catch (err) {
    if (err instanceof GithubAppApiError && (err.status === 409 || err.status === 422)) {
      await verifyExistingRepoFile(installationToken, repo, input.path, input.verifyExistingErrorMessage);
      return;
    }
    if (err instanceof GithubAppApiError && isRepoAccessError(err)) {
      throw repoUnavailableError(repo.ownerLogin, repo.name);
    }
    throw mapUpstreamError(err, input.createErrorMessage);
  }
}

async function verifyExistingRepoFile(
  installationToken: string,
  repo: GithubCreatedRepo,
  path: string,
  errorMessage: string,
): Promise<void> {
  try {
    await getRepoFileWithToken(installationToken, {
      owner: repo.ownerLogin,
      repo: repo.name,
      path,
      branch: BRANCH,
    });
  } catch (err) {
    if (err instanceof GithubAppApiError && isRepoAccessError(err)) {
      throw repoUnavailableError(repo.ownerLogin, repo.name);
    }
    throw mapUpstreamError(err, errorMessage);
  }
}

function isRepoAccessError(err: GithubAppApiError): boolean {
  return err.status === 403 || err.status === 404;
}

function repoUnavailableError(owner: string, repoName: string): ContextTreeInitializeError {
  return new ContextTreeInitializeError(
    409,
    "repo_unavailable",
    `GitHub repo ${owner}/${repoName} is not accessible to this team's GitHub App installation.`,
  );
}

function mapUpstreamError(err: unknown, message: string): ContextTreeInitializeError {
  if (err instanceof ContextTreeInitializeError) {
    return err;
  }
  return new ContextTreeInitializeError(502, "upstream", message);
}

function normalizeInlineText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}
