import { generateKeyPairSync, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { describe, expect, it } from "vitest";
import { agents } from "../db/schema/agents.js";
import { clients } from "../db/schema/clients.js";
import { githubAppInstallations } from "../db/schema/github-app-installations.js";
import { gitlabConnections } from "../db/schema/gitlab-connections.js";
import { members } from "../db/schema/members.js";
import { organizationSettings } from "../db/schema/organization-settings.js";
import { organizations } from "../db/schema/organizations.js";
import { createAgent } from "../services/agents/identity.js";
import { projectGitlabConnectionReadiness } from "../services/scm/gitlab/connections.js";
import { getTeamSetupCapabilities } from "../services/setup-capabilities.js";
import { uuidv7 } from "../uuid.js";
import { createTestAdmin, seedHealthyAgentRuntime, useTestApp } from "./helpers.js";

const observedAt = new Date("2026-07-23T08:00:00.000Z");
const githubAppPrivateKey = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
}).privateKey;
const githubAppCredentials = {
  appId: "12345",
  privateKeyPem: githubAppPrivateKey,
  slug: "first-tree-test",
  webhookSecret: "setup-webhook-secret",
};

type Scenario = Awaited<ReturnType<typeof createScenario>>;

async function createScenario(app: FastifyInstance, role: "admin" | "member" = "admin") {
  const identity = await createTestAdmin(app);
  const organizationId = `org-setup-${randomUUID().slice(0, 8)}`;
  const memberId = uuidv7();
  let humanAgentUuid = "";

  await app.db.transaction(async (tx) => {
    await tx.insert(organizations).values({
      id: organizationId,
      name: `setup-${randomUUID().slice(0, 8)}`,
      displayName: "Setup Contract Team",
    });
    const human = await createAgent(tx as unknown as typeof app.db, {
      name: `setup-human-${randomUUID().slice(0, 8)}`,
      type: "human",
      displayName: "Setup Human",
      managerId: memberId,
      organizationId,
      source: "admin-api",
    });
    humanAgentUuid = human.uuid;
    await tx.insert(members).values({
      id: memberId,
      userId: identity.userId,
      organizationId,
      agentId: human.uuid,
      role,
    });
  });

  return { ...identity, organizationId, memberId, humanAgentUuid };
}

async function attachMember(app: FastifyInstance, organizationId: string, role: "admin" | "member"): Promise<Scenario> {
  const identity = await createTestAdmin(app);
  const memberId = uuidv7();
  let humanAgentUuid = "";
  await app.db.transaction(async (tx) => {
    const human = await createAgent(tx as unknown as typeof app.db, {
      name: `setup-human-${randomUUID().slice(0, 8)}`,
      type: "human",
      displayName: "Setup Human",
      managerId: memberId,
      organizationId,
      source: "admin-api",
    });
    humanAgentUuid = human.uuid;
    await tx.insert(members).values({
      id: memberId,
      userId: identity.userId,
      organizationId,
      agentId: human.uuid,
      role,
    });
  });
  return { ...identity, organizationId, memberId, humanAgentUuid };
}

async function seedSetting(
  app: FastifyInstance,
  scenario: Scenario,
  namespace: "context_tree" | "context_tree_features",
  value: Record<string, unknown>,
): Promise<void> {
  await app.db.insert(organizationSettings).values({
    organizationId: scenario.organizationId,
    namespace,
    value,
    version: 1,
    updatedBy: scenario.userId,
  });
}

async function seedGithubInstallation(
  app: FastifyInstance,
  scenario: Scenario,
  options: {
    accountLogin?: string;
    pullRequests?: "read" | "write";
    suspended?: boolean;
    events?: string[];
  } = {},
): Promise<void> {
  const installationId = Number.parseInt(randomUUID().replaceAll("-", "").slice(0, 10), 16);
  await app.db.insert(githubAppInstallations).values({
    id: uuidv7(),
    installationId,
    accountType: "Organization",
    accountLogin: options.accountLogin ?? "acme",
    accountGithubId: installationId + 1,
    installerGithubId: installationId + 2,
    requesterGithubId: null,
    hubOrganizationId: scenario.organizationId,
    permissions: {
      metadata: "read",
      pull_requests: options.pullRequests ?? "write",
    },
    events: options.events ?? ["pull_request", "issue_comment", "pull_request_review_comment"],
    suspendedAt: options.suspended ? new Date("2026-07-22T08:00:00.000Z") : null,
  });
}

async function seedGitlabConnection(
  app: FastifyInstance,
  scenario: Scenario,
  options: {
    origin?: string;
    firstSeenAt?: Date | null;
    lastValidInboundAt?: Date | null;
    lastSystemHookInboundAt?: Date | null;
    lastProjectHookInboundAt?: Date | null;
    lastSystemHookMergeRequestInboundAt?: Date | null;
    lastProcessingFailureAt?: Date | null;
  } = {},
): Promise<string> {
  const id = uuidv7();
  await app.db.insert(gitlabConnections).values({
    id,
    organizationId: scenario.organizationId,
    displayName: "Setup GitLab",
    instanceOrigin: options.origin ?? "https://gitlab.internal",
    tokenHash: `setup-${randomUUID()}`,
    endpointFirstSeenAt: options.firstSeenAt ?? null,
    lastValidInboundAt: options.lastValidInboundAt ?? null,
    lastSystemHookInboundAt: options.lastSystemHookInboundAt ?? null,
    lastProjectHookInboundAt: options.lastProjectHookInboundAt ?? null,
    lastSystemHookMergeRequestInboundAt: options.lastSystemHookMergeRequestInboundAt ?? null,
    lastProcessingFailureAt: options.lastProcessingFailureAt ?? null,
    createdByMemberId: scenario.memberId,
    updatedByMemberId: scenario.memberId,
  });
  return id;
}

async function createReviewer(
  app: FastifyInstance,
  scenario: Scenario,
  status: "active" | "suspended" = "active",
): Promise<{ uuid: string; displayName: string }> {
  const clientId = `setup-client-${randomUUID().slice(0, 8)}`;
  await app.db.insert(clients).values({
    id: clientId,
    userId: scenario.userId,
    organizationId: scenario.organizationId,
    status: "connected",
  });
  const reviewer = await createAgent(app.db, {
    name: `setup-reviewer-${randomUUID().slice(0, 8)}`,
    type: "agent",
    displayName: "Context Reviewer",
    managerId: scenario.memberId,
    organizationId: scenario.organizationId,
    clientId,
  });
  if (status !== "active") {
    await app.db.update(agents).set({ status }).where(eq(agents.uuid, reviewer.uuid));
  }
  await seedHealthyAgentRuntime(app, {
    agentUuid: reviewer.uuid,
    clientId,
    now: observedAt,
  });
  return { uuid: reviewer.uuid, displayName: reviewer.displayName };
}

async function seedGithubReview(
  app: FastifyInstance,
  scenario: Scenario,
  options: {
    reviewer?: { uuid: string } | null;
    enabled?: boolean;
    accountLogin?: string;
    pullRequests?: "read" | "write";
    suspended?: boolean;
    events?: string[];
  } = {},
): Promise<void> {
  await seedSetting(app, scenario, "context_tree", {
    provider: "github",
    repo: "https://github.com/acme/setup-context-tree.git",
    branch: "main",
  });
  await seedSetting(app, scenario, "context_tree_features", {
    contextReviewer: {
      enabled: options.enabled ?? true,
      agentUuid: options.enabled === false ? null : (options.reviewer?.uuid ?? uuidv7()),
    },
  });
  await seedGithubInstallation(app, scenario, {
    accountLogin: options.accountLogin,
    pullRequests: options.pullRequests,
    suspended: options.suspended,
    events: options.events,
  });
}

async function seedGitlabReview(
  app: FastifyInstance,
  scenario: Scenario,
  options: {
    connectionOrigin?: string;
    repoOrigin?: string;
    firstSeenAt?: Date | null;
    lastValidInboundAt?: Date | null;
    lastSystemHookInboundAt?: Date | null;
    lastProjectHookInboundAt?: Date | null;
    lastSystemHookMergeRequestInboundAt?: Date | null;
    lastProcessingFailureAt?: Date | null;
    reviewer: { uuid: string };
  },
): Promise<void> {
  await seedGitlabConnection(app, scenario, {
    origin: options.connectionOrigin,
    firstSeenAt: options.firstSeenAt,
    lastValidInboundAt: options.lastValidInboundAt,
    lastSystemHookInboundAt: options.lastSystemHookInboundAt,
    lastProjectHookInboundAt: options.lastProjectHookInboundAt,
    lastSystemHookMergeRequestInboundAt: options.lastSystemHookMergeRequestInboundAt,
    lastProcessingFailureAt: options.lastProcessingFailureAt,
  });
  await seedSetting(app, scenario, "context_tree", {
    provider: "gitlab",
    repo: `${options.repoOrigin ?? "https://gitlab.internal"}/acme/setup-context-tree.git`,
    branch: "main",
  });
  await seedSetting(app, scenario, "context_tree_features", {
    contextReviewer: { enabled: true, agentUuid: options.reviewer.uuid },
  });
}

function project(
  app: FastifyInstance,
  scenario: Scenario,
  options: {
    githubAppCredentials?: {
      appId: string;
      privateKeyPem: string;
      slug?: string;
      webhookSecret?: string;
    };
  } = { githubAppCredentials },
) {
  return getTeamSetupCapabilities(app.db, scenario.organizationId, {
    now: () => observedAt,
    ...options,
  });
}

function withoutObservedAt(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutObservedAt);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== "observedAt")
      .map(([key, nested]) => [key, withoutObservedAt(nested)]),
  );
}

describe("projectGitlabConnectionReadiness", () => {
  it.each([
    ["waiting", null, null, null, "waiting"],
    ["transport only", new Date("2026-07-23T08:00:00.000Z"), null, null, "transport_received"],
    [
      "MR verified",
      new Date("2026-07-23T08:00:00.000Z"),
      new Date("2026-07-23T08:01:00.000Z"),
      null,
      "routing_verified",
    ],
    [
      "failure without MR",
      new Date("2026-07-23T08:00:00.000Z"),
      null,
      new Date("2026-07-23T08:01:00.000Z"),
      "needs_attention",
    ],
    [
      "same-time failure wins",
      new Date("2026-07-23T08:00:00.000Z"),
      new Date("2026-07-23T08:01:00.000Z"),
      new Date("2026-07-23T08:01:00.000Z"),
      "needs_attention",
    ],
    [
      "newer MR recovers",
      new Date("2026-07-23T08:02:00.000Z"),
      new Date("2026-07-23T08:02:00.000Z"),
      new Date("2026-07-23T08:01:00.000Z"),
      "routing_verified",
    ],
  ] as const)("%s", (_label, lastValidInboundAt, lastSystemHookMergeRequestInboundAt, lastProcessingFailureAt, expected) => {
    expect(
      projectGitlabConnectionReadiness({
        lastValidInboundAt,
        lastSystemHookMergeRequestInboundAt,
        lastProcessingFailureAt,
      }),
    ).toBe(expected);
  });
});

describe("Team setup capabilities", () => {
  const getApp = useTestApp();

  it("keeps untouched optional providers and an unbound Context Tree neutral", async () => {
    const app = getApp();
    const scenario = await createScenario(app);

    await expect(project(app, scenario)).resolves.toEqual({
      organizationId: scenario.organizationId,
      repositoryAutomation: {
        providers: [
          {
            provider: "github",
            adoption: "available",
            health: "not_observed",
            blockers: [],
            observedAt: observedAt.toISOString(),
          },
          {
            provider: "gitlab",
            adoption: "available",
            health: "not_observed",
            blockers: [],
            observedAt: observedAt.toISOString(),
          },
        ],
      },
      contextTree: {
        binding: { state: "unbound" },
        blockers: [],
      },
    });
  });

  it("recognizes commit_comment as an active GitHub repository automation event", async () => {
    const app = getApp();
    const scenario = await createScenario(app);
    await seedGithubInstallation(app, scenario, { events: ["commit_comment"] });

    const projection = await project(app, scenario);
    expect(projection.repositoryAutomation.providers[0]).toMatchObject({
      provider: "github",
      adoption: "enabled",
      health: "ready",
      blockers: [],
    });
  });

  it("fails closed for malformed, unresolved, and provider-mismatched Tree bindings", async () => {
    const app = getApp();
    const malformed = await createScenario(app);
    await seedSetting(app, malformed, "context_tree", { repo: "", branch: "main" });
    await expect(project(app, malformed)).resolves.toMatchObject({
      contextTree: {
        binding: { state: "invalid" },
        blockers: [{ code: "context_tree_binding_invalid", actionKind: "repair_tree_binding" }],
      },
    });

    const unresolved = await createScenario(app);
    await seedSetting(app, unresolved, "context_tree", {
      repo: "git@unknown.example:acme/tree.git",
      branch: "main",
    });
    await expect(project(app, unresolved)).resolves.toMatchObject({
      contextTree: {
        binding: { state: "invalid" },
        blockers: [{ code: "context_tree_provider_unresolved", actionKind: "repair_tree_binding" }],
      },
    });

    const mismatched = await createScenario(app);
    await seedSetting(app, mismatched, "context_tree", {
      provider: "github",
      repo: "https://gitlab.internal/acme/tree.git",
      branch: "main",
    });
    await expect(project(app, mismatched)).resolves.toMatchObject({
      contextTree: {
        binding: { state: "invalid" },
        blockers: [{ code: "context_tree_provider_unresolved", actionKind: "repair_tree_binding" }],
      },
    });
  });

  it("projects GitHub repository automation states and ignores leftover Context Reviewer rows", async () => {
    const app = getApp();

    // Every scenario keeps a retired `context_tree_features` row with an
    // enabled Reviewer: it must not add an automatic-review projection.
    const ready = await createScenario(app);
    await seedGithubReview(app, ready, { reviewer: await createReviewer(app, ready) });
    const readyProjection = await project(app, ready);
    expect(readyProjection.repositoryAutomation.providers[0]).toMatchObject({
      provider: "github",
      adoption: "enabled",
      health: "ready",
      blockers: [],
    });
    expect(readyProjection.contextTree).toEqual({
      binding: {
        state: "bound",
        provider: "github",
        repo: expect.any(String),
        branch: expect.any(String),
      },
      blockers: [],
    });

    const suspended = await createScenario(app);
    await seedGithubReview(app, suspended, { reviewer: await createReviewer(app, suspended), suspended: true });
    expect((await project(app, suspended)).repositoryAutomation.providers[0]).toMatchObject({
      provider: "github",
      adoption: "enabled",
      health: "unavailable",
      blockers: [{ code: "github_app_suspended" }],
    });

    const missingApp = await createScenario(app);
    await seedGithubReview(app, missingApp, { reviewer: await createReviewer(app, missingApp) });
    expect(
      (await project(app, missingApp, { githubAppCredentials: undefined })).repositoryAutomation.providers[0],
    ).toMatchObject({
      provider: "github",
      adoption: "enabled",
      health: "unavailable",
      blockers: [{ code: "github_app_not_configured", resolutionOwner: "operator", actionKind: null }],
    });

    const missingEvents = await createScenario(app);
    await seedGithubReview(app, missingEvents, { reviewer: await createReviewer(app, missingEvents), events: [] });
    expect((await project(app, missingEvents)).repositoryAutomation.providers[0]).toMatchObject({
      provider: "github",
      adoption: "enabled",
      health: "unavailable",
      blockers: [{ code: "github_webhook_events_missing", resolutionOwner: "operator", actionKind: null }],
    });

    const pullRequestOnly = await createScenario(app);
    await seedGithubReview(app, pullRequestOnly, {
      reviewer: await createReviewer(app, pullRequestOnly),
      events: ["pull_request"],
    });
    expect((await project(app, pullRequestOnly)).repositoryAutomation.providers[0]).toMatchObject({
      provider: "github",
      adoption: "enabled",
      health: "ready",
      blockers: [],
    });
  });

  it("projects GitLab pending, ready, degraded, simultaneous-provider, and invalid-connection states", async () => {
    const app = getApp();

    const pending = await createScenario(app);
    const pendingReviewer = await createReviewer(app, pending);
    await seedGitlabReview(app, pending, { reviewer: pendingReviewer });
    await expect(project(app, pending)).resolves.toMatchObject({
      repositoryAutomation: {
        providers: [
          {},
          {
            provider: "gitlab",
            adoption: "configuring",
            health: "pending_verification",
            blockers: [{ code: "gitlab_webhook_not_seen" }],
          },
        ],
      },
      contextTree: {
        binding: { state: "bound", provider: "gitlab" },
      },
    });

    const legacyTransport = await createScenario(app);
    const legacyTransportReviewer = await createReviewer(app, legacyTransport);
    await seedGitlabReview(app, legacyTransport, {
      reviewer: legacyTransportReviewer,
      firstSeenAt: new Date("2026-07-22T08:00:00.000Z"),
      lastValidInboundAt: new Date("2026-07-22T09:00:00.000Z"),
    });
    await expect(project(app, legacyTransport)).resolves.toMatchObject({
      repositoryAutomation: {
        providers: [
          {},
          {
            provider: "gitlab",
            adoption: "configuring",
            health: "pending_verification",
            blockers: [{ code: "gitlab_hook_source_not_identified" }],
            gitlabHookSources: {
              legacyTransportObserved: true,
              system: "unobserved",
              project: "unobserved",
            },
          },
        ],
      },
    });

    const transportOnly = await createScenario(app);
    const transportOnlyReviewer = await createReviewer(app, transportOnly);
    await seedGitlabReview(app, transportOnly, {
      reviewer: transportOnlyReviewer,
      firstSeenAt: new Date("2026-07-22T08:00:00.000Z"),
      lastValidInboundAt: new Date("2026-07-22T09:00:00.000Z"),
      lastSystemHookInboundAt: new Date("2026-07-22T09:00:00.000Z"),
    });
    await expect(project(app, transportOnly)).resolves.toMatchObject({
      repositoryAutomation: {
        providers: [
          {},
          {
            provider: "gitlab",
            adoption: "configuring",
            health: "pending_verification",
            blockers: [
              {
                code: "gitlab_merge_request_event_not_seen",
                resolutionOwner: "admin",
                actionKind: "configure_gitlab_webhook",
              },
            ],
            gitlabHookSources: {
              legacyTransportObserved: false,
              system: "transport_received",
              project: "unobserved",
            },
          },
        ],
      },
    });

    const projectOnly = await createScenario(app);
    const projectOnlyReviewer = await createReviewer(app, projectOnly);
    await seedGitlabReview(app, projectOnly, {
      reviewer: projectOnlyReviewer,
      firstSeenAt: new Date("2026-07-22T08:00:00.000Z"),
      lastValidInboundAt: new Date("2026-07-22T09:00:00.000Z"),
      lastProjectHookInboundAt: new Date("2026-07-22T09:00:00.000Z"),
    });
    await expect(project(app, projectOnly)).resolves.toMatchObject({
      repositoryAutomation: {
        providers: [
          {},
          {
            provider: "gitlab",
            adoption: "enabled",
            health: "ready",
            blockers: [],
            gitlabHookSources: {
              legacyTransportObserved: false,
              system: "unobserved",
              project: "observed",
            },
          },
        ],
      },
    });

    const bothWithoutSystemMr = await createScenario(app);
    const bothWithoutSystemMrReviewer = await createReviewer(app, bothWithoutSystemMr);
    await seedGitlabReview(app, bothWithoutSystemMr, {
      reviewer: bothWithoutSystemMrReviewer,
      firstSeenAt: new Date("2026-07-22T08:00:00.000Z"),
      lastValidInboundAt: new Date("2026-07-22T09:00:00.000Z"),
      lastSystemHookInboundAt: new Date("2026-07-22T08:30:00.000Z"),
      lastProjectHookInboundAt: new Date("2026-07-22T09:00:00.000Z"),
    });
    await expect(project(app, bothWithoutSystemMr)).resolves.toMatchObject({
      repositoryAutomation: {
        providers: [
          {},
          {
            provider: "gitlab",
            adoption: "configuring",
            health: "pending_verification",
            blockers: [{ code: "gitlab_merge_request_event_not_seen" }],
            gitlabHookSources: {
              legacyTransportObserved: false,
              system: "transport_received",
              project: "observed",
            },
          },
        ],
      },
    });

    const ready = await createScenario(app);
    const readyReviewer = await createReviewer(app, ready);
    await seedGitlabReview(app, ready, {
      reviewer: readyReviewer,
      firstSeenAt: new Date("2026-07-22T08:00:00.000Z"),
      lastValidInboundAt: new Date("2026-07-22T09:00:00.000Z"),
      lastSystemHookMergeRequestInboundAt: new Date("2026-07-22T09:00:00.000Z"),
      lastProcessingFailureAt: new Date("2026-07-22T08:30:00.000Z"),
    });
    await seedGithubInstallation(app, ready);
    await expect(project(app, ready)).resolves.toMatchObject({
      repositoryAutomation: {
        providers: [
          { provider: "github", adoption: "enabled", health: "ready", blockers: [] },
          { provider: "gitlab", adoption: "enabled", health: "ready", blockers: [] },
        ],
      },
    });

    const failedWithoutMr = await createScenario(app);
    const failedWithoutMrReviewer = await createReviewer(app, failedWithoutMr);
    await seedGitlabReview(app, failedWithoutMr, {
      reviewer: failedWithoutMrReviewer,
      firstSeenAt: new Date("2026-07-22T08:00:00.000Z"),
      lastValidInboundAt: new Date("2026-07-22T09:00:00.000Z"),
      lastProcessingFailureAt: new Date("2026-07-22T10:00:00.000Z"),
    });
    await expect(project(app, failedWithoutMr)).resolves.toMatchObject({
      repositoryAutomation: {
        providers: [
          {},
          {
            provider: "gitlab",
            health: "degraded",
            blockers: [{ code: "gitlab_processing_failed", actionKind: "configure_gitlab_webhook" }],
          },
        ],
      },
    });

    const degraded = await createScenario(app);
    const degradedReviewer = await createReviewer(app, degraded);
    await seedGitlabReview(app, degraded, {
      reviewer: degradedReviewer,
      firstSeenAt: new Date("2026-07-22T08:00:00.000Z"),
      lastValidInboundAt: new Date("2026-07-22T09:00:00.000Z"),
      lastSystemHookMergeRequestInboundAt: new Date("2026-07-22T10:00:00.000Z"),
      lastProcessingFailureAt: new Date("2026-07-22T10:00:00.000Z"),
    });
    await expect(project(app, degraded)).resolves.toMatchObject({
      repositoryAutomation: {
        providers: [
          {},
          {
            provider: "gitlab",
            adoption: "enabled",
            health: "degraded",
            blockers: [
              {
                code: "gitlab_processing_failed",
                resolutionOwner: "admin",
                actionKind: "configure_gitlab_webhook",
              },
            ],
          },
        ],
      },
    });

    const mismatch = await createScenario(app);
    const mismatchReviewer = await createReviewer(app, mismatch);
    await seedGitlabReview(app, mismatch, {
      reviewer: mismatchReviewer,
      connectionOrigin: "https://gitlab.current",
      repoOrigin: "https://gitlab.previous",
      firstSeenAt: new Date("2026-07-22T08:00:00.000Z"),
      lastValidInboundAt: new Date("2026-07-22T09:00:00.000Z"),
      lastSystemHookMergeRequestInboundAt: new Date("2026-07-22T09:00:00.000Z"),
    });
    await expect(project(app, mismatch)).resolves.toMatchObject({
      contextTree: {
        binding: { state: "bound", provider: "gitlab" },
        blockers: [],
      },
    });

    const missingConnection = await createScenario(app);
    const missingConnectionReviewer = await createReviewer(app, missingConnection);
    await seedGitlabReview(app, missingConnection, {
      reviewer: missingConnectionReviewer,
      firstSeenAt: new Date("2026-07-22T08:00:00.000Z"),
      lastValidInboundAt: new Date("2026-07-22T09:00:00.000Z"),
      lastSystemHookMergeRequestInboundAt: new Date("2026-07-22T09:00:00.000Z"),
    });
    await app.db
      .delete(gitlabConnections)
      .where(eq(gitlabConnections.organizationId, missingConnection.organizationId));
    await expect(project(app, missingConnection)).resolves.toMatchObject({
      repositoryAutomation: {
        providers: [{}, { provider: "gitlab", adoption: "available", health: "not_observed", blockers: [] }],
      },
      contextTree: {
        binding: { state: "bound", provider: "gitlab" },
        blockers: [],
      },
    });
  });

  it("enforces active org membership, role-independent shape, and URL-selected multi-org isolation", async () => {
    const app = getApp();
    const admin = await createScenario(app, "admin");
    const member = await attachMember(app, admin.organizationId, "member");
    const foreign = await createTestAdmin(app);
    await seedSetting(app, admin, "context_tree", {
      provider: "github",
      repo: "https://github.com/acme/private-setup-tree.git",
      branch: "main",
    });
    const url = `/api/v1/orgs/${admin.organizationId}/setup-capabilities`;

    const adminResponse = await app.inject({
      method: "GET",
      url,
      headers: { authorization: `Bearer ${admin.accessToken}` },
    });
    const memberResponse = await app.inject({
      method: "GET",
      url,
      headers: { authorization: `Bearer ${member.accessToken}` },
    });
    expect(adminResponse.statusCode).toBe(200);
    expect(memberResponse.statusCode).toBe(200);
    expect(withoutObservedAt(adminResponse.json())).toEqual(withoutObservedAt(memberResponse.json()));

    await app.db.update(members).set({ role: "admin" }).where(eq(members.id, member.memberId));
    const promotedResponse = await app.inject({
      method: "GET",
      url,
      headers: { authorization: `Bearer ${member.accessToken}` },
    });
    expect(promotedResponse.statusCode).toBe(200);
    expect(withoutObservedAt(promotedResponse.json())).toEqual(withoutObservedAt(memberResponse.json()));

    const secondOrg = await createScenario(app, "admin");
    const secondMembership = await attachMember(app, secondOrg.organizationId, "member");
    await app.db
      .update(members)
      .set({ userId: admin.userId, agentId: secondMembership.humanAgentUuid })
      .where(eq(members.id, secondMembership.memberId));
    const secondResponse = await app.inject({
      method: "GET",
      url: `/api/v1/orgs/${secondOrg.organizationId}/setup-capabilities`,
      headers: { authorization: `Bearer ${admin.accessToken}` },
    });
    expect(secondResponse.statusCode).toBe(200);
    expect(secondResponse.json()).toMatchObject({
      organizationId: secondOrg.organizationId,
      contextTree: { binding: { state: "unbound" } },
    });
    expect(secondResponse.body).not.toContain("private-setup-tree");

    const foreignResponse = await app.inject({
      method: "GET",
      url,
      headers: { authorization: `Bearer ${foreign.accessToken}` },
    });
    expect(foreignResponse.statusCode).toBe(403);
    expect(foreignResponse.body).not.toContain("private-setup-tree");

    await app.db.update(members).set({ status: "left" }).where(eq(members.id, member.memberId));
    const inactiveResponse = await app.inject({
      method: "GET",
      url,
      headers: { authorization: `Bearer ${member.accessToken}` },
    });
    expect(inactiveResponse.statusCode).toBe(403);
    expect(inactiveResponse.body).not.toContain("private-setup-tree");
  });
});
