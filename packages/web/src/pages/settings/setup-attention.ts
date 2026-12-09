import type { SetupBlocker, TeamSetupCapabilities } from "@first-tree/shared";
import {
  type ContextTreeSnapshotAvailability,
  isTeamNonActionableGitlabWebContext,
} from "../context-tree-availability.js";

function hasAdminOwnedBlocker(blockers: SetupBlocker[]): boolean {
  return blockers.some((blocker) => blocker.resolutionOwner === "admin");
}

/**
 * Decide whether Team Setup needs an action from the current admin.
 *
 * The Server projection is the sole source of Team readiness here. Optional
 * capabilities stay neutral until adopted: an available provider and an
 * unbound Context Tree must not light up the Settings navigation merely
 * because they are not configured.
 */
export function teamSetupNeedsAttention(
  capabilities: TeamSetupCapabilities | null | undefined,
  role: string | null,
): boolean {
  if (role !== "admin" || !capabilities) return false;

  const repositoryAutomationNeedsAttention = capabilities.repositoryAutomation.providers.some(
    (provider) => provider.adoption !== "available" && hasAdminOwnedBlocker(provider.blockers),
  );
  const contextTreeNeedsAttention =
    capabilities.contextTree.binding.state !== "unbound" && hasAdminOwnedBlocker(capabilities.contextTree.blockers);

  return repositoryAutomationNeedsAttention || contextTreeNeedsAttention;
}

export function contextTreeSnapshotNeedsAttention(
  snapshot: ContextTreeSnapshotAvailability | null | undefined,
  role: string | null,
): boolean {
  return (
    role === "admin" && snapshot?.snapshotStatus === "unavailable" && !isTeamNonActionableGitlabWebContext(snapshot)
  );
}

export function personalSetupNeedsAttention({
  currentOrgHasUsableAgent,
  onboardingDismissedAt,
  onboardingCompletedAt,
}: {
  currentOrgHasUsableAgent: boolean;
  onboardingDismissedAt: string | null;
  onboardingCompletedAt: string | null;
}): boolean {
  return currentOrgHasUsableAgent === false || (onboardingDismissedAt !== null && onboardingCompletedAt === null);
}
