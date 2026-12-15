import {
  AGENT_STATUSES,
  AGENT_TYPES,
  AGENT_VISIBILITY,
  clientCapabilitiesSchema,
  isRuntimeProviderEnabled,
  runtimeProviderSchema,
  type SetupBlocker,
  type TeamAgentCandidate,
  type TeamAgentCandidatesOutput,
} from "@first-tree/shared";
import { and, asc, eq, ne, sql } from "drizzle-orm";
import type { Database } from "../../../db/connection.js";
import { agentPresence } from "../../../db/schema/agent-presence.js";
import { agents } from "../../../db/schema/agents.js";
import { authIdentities } from "../../../db/schema/auth-identities.js";
import { clients } from "../../../db/schema/clients.js";
import { members } from "../../../db/schema/members.js";
import { serverInstances } from "../../../db/schema/server-instances.js";
import { agentNotLandingCampaignTrialCondition } from "../../agents/access-control.js";

/**
 * Eligibility of an Agent to act as the Team's GitHub Task Agent: an active,
 * organization-visible, non-human Agent whose manager is an active member and
 * whose runtime is bound to a live Client owned by that manager.
 */
export type TaskAgent = {
  uuid: string;
  managerHumanAgentId: string;
  managerGithubLogin: string | null;
};

function blocker(code: SetupBlocker["code"], actionKind: SetupBlocker["actionKind"]): SetupBlocker {
  return { code, resolutionOwner: "admin", actionKind };
}

export async function loadValidTaskAgent(
  db: Database,
  input: { organizationId: string; agentUuid: string },
): Promise<TaskAgent | null> {
  const [agent] = await db
    .select({
      uuid: agents.uuid,
      visibility: agents.visibility,
      managerId: agents.managerId,
      runtimeProvider: agents.runtimeProvider,
      clientId: clients.id,
      clientUserId: clients.userId,
      clientRetiredAt: clients.retiredAt,
      managerUserId: members.userId,
      managerHumanAgentId: members.agentId,
      managerGithubLogin: sql<string | null>`${authIdentities.metadata}->>'login'`,
    })
    .from(agents)
    .innerJoin(members, eq(members.id, agents.managerId))
    .leftJoin(clients, eq(clients.id, agents.clientId))
    .leftJoin(authIdentities, and(eq(authIdentities.userId, members.userId), eq(authIdentities.provider, "github")))
    .where(
      and(
        eq(agents.uuid, input.agentUuid),
        eq(agents.organizationId, input.organizationId),
        eq(agents.type, "agent"),
        eq(agents.status, "active"),
        agentNotLandingCampaignTrialCondition(),
        eq(members.organizationId, input.organizationId),
        eq(members.status, "active"),
      ),
    )
    .limit(1);
  if (!agent) return null;
  if (agent.visibility !== AGENT_VISIBILITY.ORGANIZATION) return null;
  if (
    !runtimeProviderSchema.safeParse(agent.runtimeProvider).success ||
    !isRuntimeProviderEnabled(agent.runtimeProvider) ||
    !agent.clientId ||
    agent.clientUserId !== agent.managerUserId ||
    agent.clientRetiredAt !== null
  ) {
    return null;
  }
  return agent;
}

async function readDynamicRuntimeHealth(
  db: Database,
  input: {
    agentUuid: string;
    runtimeProvider: string;
    client: typeof clients.$inferSelect;
    now: Date;
    staleSeconds: number;
  },
): Promise<SetupBlocker[]> {
  const [presence] = await db.select().from(agentPresence).where(eq(agentPresence.agentId, input.agentUuid)).limit(1);
  const staleMs = input.staleSeconds * 1_000;
  const routeUnavailable =
    input.client.pausedReason !== null ||
    input.client.status !== "connected" ||
    !input.client.instanceId ||
    input.now.getTime() - input.client.lastSeenAt.getTime() > staleMs ||
    !presence ||
    presence.status !== "online" ||
    presence.clientId !== input.client.id ||
    presence.instanceId !== input.client.instanceId ||
    input.now.getTime() - presence.lastSeenAt.getTime() > staleMs ||
    (presence.runtimeState !== "idle" && presence.runtimeState !== "working");
  if (routeUnavailable || !input.client.instanceId) {
    return [blocker("context_review_agent_runtime_unavailable", "open_agent_owner_flow")];
  }

  const [instance] = await db
    .select({ lastHeartbeat: serverInstances.lastHeartbeat })
    .from(serverInstances)
    .where(eq(serverInstances.instanceId, input.client.instanceId))
    .limit(1);
  if (!instance || input.now.getTime() - instance.lastHeartbeat.getTime() > staleMs) {
    return [blocker("context_review_agent_runtime_unavailable", "open_agent_owner_flow")];
  }

  const capabilities = clientCapabilitiesSchema.safeParse(input.client.metadata?.capabilities);
  const capability = capabilities.success ? capabilities.data[input.runtimeProvider] : undefined;
  if (
    presence.runtimeType !== input.runtimeProvider ||
    !capability ||
    capability.state !== "ok" ||
    capability.available !== true
  ) {
    return [blocker("context_review_agent_runtime_unavailable", "open_agent_owner_flow")];
  }
  return [];
}

/** Structurally eligible, organization-visible Agents managed by active Team Admins. */
export async function listEligibleTaskAgents(
  db: Database,
  input: {
    organizationId: string;
    now: Date;
    staleSeconds: number;
  },
): Promise<TeamAgentCandidatesOutput> {
  const rows = await db
    .select({
      uuid: agents.uuid,
      name: agents.name,
      displayName: agents.displayName,
      runtimeProvider: agents.runtimeProvider,
      clientId: agents.clientId,
      managerUserId: members.userId,
    })
    .from(agents)
    .innerJoin(
      members,
      and(
        eq(members.id, agents.managerId),
        eq(members.organizationId, input.organizationId),
        eq(members.status, "active"),
        eq(members.role, "admin"),
      ),
    )
    .where(
      and(
        eq(agents.organizationId, input.organizationId),
        eq(agents.visibility, AGENT_VISIBILITY.ORGANIZATION),
        eq(agents.status, AGENT_STATUSES.ACTIVE),
        ne(agents.type, AGENT_TYPES.HUMAN),
        agentNotLandingCampaignTrialCondition(),
      ),
    )
    .orderBy(asc(agents.createdAt), asc(agents.uuid));

  const items: TeamAgentCandidate[] = [];
  for (const row of rows) {
    if (
      !row.clientId ||
      !row.managerUserId ||
      !runtimeProviderSchema.safeParse(row.runtimeProvider).success ||
      !isRuntimeProviderEnabled(row.runtimeProvider)
    ) {
      continue;
    }
    const [client] = await db.select().from(clients).where(eq(clients.id, row.clientId)).limit(1);
    if (!client || client.userId !== row.managerUserId || client.retiredAt !== null) continue;
    const healthBlockers = await readDynamicRuntimeHealth(db, {
      agentUuid: row.uuid,
      runtimeProvider: row.runtimeProvider,
      client,
      now: input.now,
      staleSeconds: input.staleSeconds,
    });
    items.push({
      uuid: row.uuid,
      name: row.name,
      displayName: row.displayName,
      visibility: AGENT_VISIBILITY.ORGANIZATION,
      runtime: {
        health: healthBlockers.length === 0 ? "ready" : "degraded",
        blockers: healthBlockers,
      },
    });
  }
  return {
    items,
    blockers: items.length === 0 ? [blocker("context_review_no_eligible_agent", "open_agent_owner_flow")] : [],
  };
}
