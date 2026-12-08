import type { LandingCampaignActionContext } from "@first-tree/shared";
import type { ManagedAgent } from "../../api/agents.js";
import { postOnboardingStartChat, reportOnboardingEvent } from "../../api/onboarding-events.js";
import type { TreeBindingPlan } from "./onboarding-flow.js";
import { ensureSourceReposRegistered } from "./provision-tree.js";

/**
 * Shared onboarding start-chat plumbing: register the selected source repos,
 * then create-or-reuse the first chat through the server kickoff endpoint.
 */

export type StartChatAgent = ManagedAgent;

export async function ensureStartChatRepos(
  organizationId: string | null,
  sourceRepos: readonly string[],
): Promise<void> {
  if (!organizationId || sourceRepos.length === 0) return;
  await ensureSourceReposRegistered(organizationId, sourceRepos);
}

export async function startOnboardingChat(args: {
  /** Only the uuid is sent; the narrow Pick lets the team-agent quick start
   *  pass a roster `Agent` (a teammate's org-visible agent) as well as the
   *  member's own `ManagedAgent`. */
  agent: Pick<StartChatAgent, "uuid">;
  bootstrap: string;
  /** The selected org — scopes the membership completion stamped by the server. */
  organizationId: string | null;
  /** Display title for the created chat. */
  topic: string;
  treeBindingPlan: TreeBindingPlan | "none";
  joinPath?: "invite";
  complete?: boolean;
  /**
   * Onboarding stamp written once the chat exists — supersedes `complete`
   * server-side. Personal-agent completion uses `"completed"`; Team-agent quick
   * start uses `"invitee_skip"` so personal setup remains resumable.
   */
  stamp?: "completed" | "invitee_skip" | "none";
  /** Funnel-event label override; defaults to the joinPath-derived type. */
  startChatType?: string;
  /** Campaign + repo pair used by both action entry paths for dedup. */
  campaignAction?: LandingCampaignActionContext;
}): Promise<string> {
  // Create-or-reuse the start-chat target and send the bootstrap in one idempotent
  // server call. First-chat paths can let the server stamp completion after the
  // user-facing chat exists.
  // A failure here surfaces to the caller rather than being swallowed.
  const { chatId } = await postOnboardingStartChat({
    ...(args.organizationId ? { organizationId: args.organizationId } : {}),
    agentUuid: args.agent.uuid,
    bootstrap: args.bootstrap,
    topic: args.topic,
    complete: args.complete,
    // Campaign action chats already carry a selected task. Every ordinary
    // onboarding chat opts into the versioned Orientation contract; omitting
    // this field on older Web bundles preserves the server's immediate wake.
    ...(args.campaignAction ? {} : { orientation: 1 as const }),
    ...(args.stamp ? { stamp: args.stamp } : {}),
    ...(args.campaignAction ? { campaignAction: args.campaignAction } : {}),
  });
  void reportOnboardingEvent("kickoff_chat_started", {
    agentUuid: args.agent.uuid,
    chatId,
    treeBindingPlan: args.treeBindingPlan,
    startChatType: args.startChatType ?? (args.joinPath === "invite" ? "team-onboarding" : "onboarding"),
    ...(args.joinPath ? { joinPath: args.joinPath } : {}),
  });
  return chatId;
}
