import {
  ORG_SETTINGS_NAMESPACES,
  type OrgGithubFeaturesOutput,
  type OrgGithubFeaturesStorage,
  type SetupBlocker,
  type TeamAgentCandidatesOutput,
} from "@first-tree/shared";
import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../db/connection.js";
import { organizationSettings } from "../db/schema/organization-settings.js";
import { organizations } from "../db/schema/organizations.js";
import { ConflictError, NotFoundError } from "../errors.js";
import { findInstallationByOrg, type InstallationRow } from "./scm/github/app-installations.js";
import { listEligibleTaskAgents, loadValidTaskAgent } from "./scm/github/task-agent-eligibility.js";
import { getOrgSetting } from "./settings/organization.js";

export class TeamAgentSettingsError extends ConflictError {
  constructor(
    readonly blocker: SetupBlocker,
    message = "GitHub Task Agent is not ready",
  ) {
    super(message, { code: blocker.code });
    this.name = "TeamAgentSettingsError";
  }
}

function blocker(
  code: SetupBlocker["code"],
  actionKind: SetupBlocker["actionKind"],
  resolutionOwner: SetupBlocker["resolutionOwner"] = "admin",
): SetupBlocker {
  return { code, resolutionOwner, actionKind };
}

async function lockOrganization(db: Database, organizationId: string): Promise<void> {
  const [row] = await db
    .select({ id: organizations.id })
    .from(organizations)
    .where(eq(organizations.id, organizationId))
    .for("update")
    .limit(1);
  if (!row) throw new NotFoundError(`Organization "${organizationId}" not found`);
}

async function readStorage(db: Database, organizationId: string): Promise<OrgGithubFeaturesStorage> {
  const [row] = await db
    .select({ value: organizationSettings.value })
    .from(organizationSettings)
    .where(
      and(
        eq(organizationSettings.organizationId, organizationId),
        eq(organizationSettings.namespace, "github_features"),
      ),
    )
    .limit(1);
  return ORG_SETTINGS_NAMESPACES.github_features.storage.parse(row?.value ?? {});
}

function taskReplyInstallationBlocker(installation: InstallationRow | null): SetupBlocker | null {
  if (!installation) return null;
  if (installation.suspendedAt) return blocker("github_app_suspended", "manage_github_installation");
  if (installation.permissions.issues !== "write" || installation.permissions.pull_requests !== "write") {
    return blocker("github_app_task_reply_permission_required", "manage_github_installation");
  }
  return null;
}

async function writeStorage(
  db: Database,
  organizationId: string,
  storage: OrgGithubFeaturesStorage,
  updatedBy: string,
): Promise<void> {
  const validated = ORG_SETTINGS_NAMESPACES.github_features.storage.parse(storage);
  await db
    .insert(organizationSettings)
    .values({
      organizationId,
      namespace: "github_features",
      value: validated,
      version: 1,
      updatedBy,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [organizationSettings.organizationId, organizationSettings.namespace],
      set: {
        value: validated,
        version: sql`${organizationSettings.version} + 1`,
        updatedBy,
        updatedAt: new Date(),
      },
    });
}

export async function getTeamAgentUuid(db: Database, organizationId: string): Promise<string | null> {
  return (await readStorage(db, organizationId)).teamAgent.agentUuid;
}

export async function listTeamAgentCandidates(
  db: Database,
  input: {
    organizationId: string;
    appSlug: string | null | undefined;
    now: Date;
    staleSeconds: number;
  },
): Promise<TeamAgentCandidatesOutput> {
  if (!input.appSlug?.trim()) {
    return {
      items: [],
      blockers: [blocker("github_app_slug_missing", null, "operator")],
    };
  }
  const [candidates, installation] = await Promise.all([
    listEligibleTaskAgents(db, input),
    findInstallationByOrg(db, input.organizationId),
  ]);
  const installationBlocker = taskReplyInstallationBlocker(installation);
  if (installationBlocker) return { items: [], blockers: [installationBlocker] };
  return candidates;
}

export async function putTeamAgentAssignment(
  db: Database,
  organizationId: string,
  agentUuid: string | null,
  options: { updatedBy: string; appSlug: string | null | undefined },
): Promise<OrgGithubFeaturesOutput> {
  if (agentUuid !== null && !options.appSlug?.trim()) {
    throw new TeamAgentSettingsError(
      blocker("github_app_slug_missing", null, "operator"),
      "GitHub App login is required before selecting a GitHub Task Agent",
    );
  }

  await db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as Database;
    await lockOrganization(tx, organizationId);
    const current = await readStorage(tx, organizationId);

    if (agentUuid !== null) {
      const installationBlocker = taskReplyInstallationBlocker(await findInstallationByOrg(tx, organizationId));
      if (installationBlocker) {
        throw new TeamAgentSettingsError(
          installationBlocker,
          "The GitHub App installation is not ready to publish App-authored task replies",
        );
      }
      const agent = await loadValidTaskAgent(tx, { organizationId, agentUuid });
      if (!agent) {
        throw new TeamAgentSettingsError(
          blocker("context_review_agent_missing", "select_team_agent"),
          "GitHub Task Agent must be an active organization-visible non-human Agent with a managed runtime",
        );
      }
    }
    if (current.teamAgent.agentUuid === agentUuid) return;

    await writeStorage(tx, organizationId, { teamAgent: { agentUuid } }, options.updatedBy);
  });

  return getOrgSetting(db, organizationId, "github_features");
}
