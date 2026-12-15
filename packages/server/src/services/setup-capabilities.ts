import {
  GITLAB_CONNECTION_READINESS,
  resolveContextTreeProvider,
  type SetupBlocker,
  type SetupContextTreeBinding,
  type SetupRepositoryAutomationProvider,
  type TeamSetupCapabilities,
  teamSetupCapabilitiesSchema,
} from "@first-tree/shared";
import { eq } from "drizzle-orm";
import type { Database } from "../db/connection.js";
import { gitlabConnections } from "../db/schema/gitlab-connections.js";
import { getOrgContextTreeRuntime } from "./context-tree/settings.js";
import type { GithubAppCredentials } from "./scm/github/app.js";
import { findInstallationByOrg, type InstallationRow } from "./scm/github/app-installations.js";
import { projectGitlabConnectionReadiness } from "./scm/gitlab/connections.js";

const GITHUB_REPOSITORY_AUTOMATION_EVENTS: ReadonlySet<string> = new Set([
  "commit_comment",
  "discussion",
  "discussion_comment",
  "issue_comment",
  "issues",
  "pull_request",
  "pull_request_review",
  "pull_request_review_comment",
]);

export type SetupCapabilitiesOptions = {
  now?: () => Date;
  githubAppCredentials?: GithubAppCredentials & { slug?: string; webhookSecret?: string };
};

function blocker(
  code: SetupBlocker["code"],
  resolutionOwner: SetupBlocker["resolutionOwner"],
  actionKind: SetupBlocker["actionKind"],
): SetupBlocker {
  return { code, resolutionOwner, actionKind };
}

function githubRepositoryAutomationEventsReady(events: string[]): boolean {
  return events.some((event) => GITHUB_REPOSITORY_AUTOMATION_EVENTS.has(event));
}

function projectRepositoryAutomation(
  installation: InstallationRow | null,
  gitlabConnection: typeof gitlabConnections.$inferSelect | null,
  githubWebhookConfigured: boolean,
  observedAt: string,
): SetupRepositoryAutomationProvider[] {
  const github: SetupRepositoryAutomationProvider = !installation
    ? {
        provider: "github",
        adoption: "available",
        health: "not_observed",
        blockers: [],
        observedAt,
      }
    : !githubWebhookConfigured
      ? {
          provider: "github",
          adoption: "enabled",
          health: "unavailable",
          blockers: [blocker("github_app_not_configured", "operator", null)],
          observedAt,
        }
      : installation.suspendedAt
        ? {
            provider: "github",
            adoption: "enabled",
            health: "unavailable",
            blockers: [blocker("github_app_suspended", "admin", "manage_github_installation")],
            observedAt,
          }
        : !githubRepositoryAutomationEventsReady(installation.events)
          ? {
              provider: "github",
              adoption: "enabled",
              health: "unavailable",
              blockers: [blocker("github_webhook_events_missing", "operator", null)],
              observedAt,
            }
          : {
              provider: "github",
              adoption: "enabled",
              health: "ready",
              blockers: [],
              observedAt,
            };

  let gitlab: SetupRepositoryAutomationProvider;
  const gitlabReadiness = gitlabConnection ? projectGitlabConnectionReadiness(gitlabConnection) : null;
  const systemHookObserved =
    gitlabConnection?.lastSystemHookInboundAt != null || gitlabConnection?.lastSystemHookMergeRequestInboundAt != null;
  const projectHookObserved = gitlabConnection?.lastProjectHookInboundAt != null;
  const legacyTransportObserved =
    gitlabConnection?.lastValidInboundAt != null && !systemHookObserved && !projectHookObserved;
  const gitlabHookSources = {
    legacyTransportObserved,
    system:
      gitlabReadiness === GITLAB_CONNECTION_READINESS.needsAttention
        ? ("needs_attention" as const)
        : gitlabReadiness === GITLAB_CONNECTION_READINESS.routingVerified
          ? ("routing_verified" as const)
          : systemHookObserved
            ? ("transport_received" as const)
            : ("unobserved" as const),
    project: projectHookObserved ? ("observed" as const) : ("unobserved" as const),
  };
  if (!gitlabConnection) {
    gitlab = {
      provider: "gitlab",
      adoption: "available",
      health: "not_observed",
      blockers: [],
      observedAt,
    };
  } else if (gitlabReadiness === GITLAB_CONNECTION_READINESS.needsAttention) {
    gitlab = {
      provider: "gitlab",
      adoption: "enabled",
      health: "degraded",
      blockers: [blocker("gitlab_processing_failed", "admin", "configure_gitlab_webhook")],
      observedAt,
      gitlabHookSources,
    };
  } else if (legacyTransportObserved) {
    gitlab = {
      provider: "gitlab",
      adoption: "configuring",
      health: "pending_verification",
      blockers: [blocker("gitlab_hook_source_not_identified", "admin", "configure_gitlab_webhook")],
      observedAt,
      gitlabHookSources,
    };
  } else if (!systemHookObserved && !projectHookObserved) {
    gitlab = {
      provider: "gitlab",
      adoption: "configuring",
      health: "pending_verification",
      blockers: [blocker("gitlab_webhook_not_seen", "admin", "configure_gitlab_webhook")],
      observedAt,
      gitlabHookSources,
    };
  } else if (systemHookObserved && gitlabReadiness === GITLAB_CONNECTION_READINESS.transportReceived) {
    gitlab = {
      provider: "gitlab",
      adoption: "configuring",
      health: "pending_verification",
      blockers: [blocker("gitlab_merge_request_event_not_seen", "admin", "configure_gitlab_webhook")],
      observedAt,
      gitlabHookSources,
    };
  } else {
    gitlab = {
      provider: "gitlab",
      adoption: "enabled",
      health: "ready",
      blockers: [],
      observedAt,
      gitlabHookSources,
    };
  }

  return [github, gitlab];
}

/**
 * Project stable Team-scoped setup facts for the permanent Setup surface.
 *
 * The projection is deliberately read-only and caller-independent: Admin and
 * Member receive the same facts. The Web layer decides whether a blocker is
 * actionable for the current role; this service never persists a synthetic
 * "setup complete" bit or turns untouched optional providers into debt.
 */
export async function getTeamSetupCapabilities(
  db: Database,
  organizationId: string,
  options: SetupCapabilitiesOptions = {},
): Promise<TeamSetupCapabilities> {
  const now = options.now?.() ?? new Date();
  const observedAt = now.toISOString();
  const [runtime, installation, gitlabRows] = await Promise.all([
    getOrgContextTreeRuntime(db, organizationId),
    findInstallationByOrg(db, organizationId),
    db.select().from(gitlabConnections).where(eq(gitlabConnections.organizationId, organizationId)).limit(1),
  ]);
  const gitlabConnection = gitlabRows[0] ?? null;

  const contextTreeBlockers: SetupBlocker[] = [];
  let binding: SetupContextTreeBinding;
  if (runtime.bindingState === "unbound") {
    binding = { state: "unbound" };
  } else if (runtime.bindingState === "invalid") {
    binding = { state: "invalid" };
    contextTreeBlockers.push(blocker("context_tree_binding_invalid", "admin", "repair_tree_binding"));
  } else {
    const resolution = resolveContextTreeProvider({
      repo: runtime.repo,
      declaredProvider: runtime.provider,
      gitlabInstanceOrigin: runtime.gitlabConnection?.instanceOrigin,
    });
    if (!runtime.repo || !runtime.branch || !resolution.provider || !resolution.declaredProviderMatches) {
      binding = { state: "invalid" };
      contextTreeBlockers.push(blocker("context_tree_provider_unresolved", "admin", "repair_tree_binding"));
    } else {
      binding = {
        state: "bound",
        provider: resolution.provider,
        repo: runtime.repo,
        branch: runtime.branch,
      };
    }
  }

  return teamSetupCapabilitiesSchema.parse({
    organizationId,
    repositoryAutomation: {
      providers: projectRepositoryAutomation(
        installation,
        gitlabConnection,
        Boolean(options.githubAppCredentials?.webhookSecret),
        observedAt,
      ),
    },
    contextTree: {
      binding,
      blockers: contextTreeBlockers,
    },
  });
}
