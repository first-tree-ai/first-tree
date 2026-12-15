import type { GithubAppInstallationOutput, InitializeContextTreeResponse, ResourceRow } from "@first-tree/shared";
import { getNewChatDefaultCandidates } from "../api/agents.js";
import { ApiError } from "../api/client.js";
import { createMeTaskChat } from "../api/me-chats.js";
import { getGithubFeaturesSetting } from "../api/org-settings.js";
import { listTeamResourcesForOrg } from "../api/resources.js";

/**
 * Pure pieces of the Context page "Create Context Tree" flow: the GitHub App
 * readiness pre-check, the initializer error copy, the resume marker, and the
 * follow-up task that asks the Team's Agent to write the first nodes.
 *
 * The Server stays the authority for every check here. The pre-check only
 * decides which step to show first; `POST /context-tree/initialize` repeats
 * each check with a freshly minted installation token.
 */

/**
 * Installation permissions the initializer requires. Mirrors
 * `hasInitializationPermissions` in the Server's context-tree route: the App
 * creates the repo (administration), writes `NODE.md` (contents), and writes the
 * validation workflow (workflows).
 */
export const REQUIRED_INSTALLATION_PERMISSIONS = ["administration", "contents", "workflows"] as const;

export type InstallationReadiness =
  | { kind: "missing" }
  | { kind: "suspended"; manageUrl: string }
  | { kind: "permissions"; manageUrl: string; missing: readonly string[] }
  | { kind: "ready" };

export function installationReadiness(installation: GithubAppInstallationOutput | null): InstallationReadiness {
  if (!installation) return { kind: "missing" };
  if (installation.suspended) return { kind: "suspended", manageUrl: installation.manageUrl };
  const missing = REQUIRED_INSTALLATION_PERMISSIONS.filter((name) => installation.permissions[name] !== "write");
  if (missing.length > 0) return { kind: "permissions", manageUrl: installation.manageUrl, missing };
  return { kind: "ready" };
}

/** What the user can do about a failed create. */
export type CreateFailureAction =
  /** Connect (install) the GitHub App — auto-resumes once connected. */
  | "connect_github"
  /** Accept or grant permissions/access on GitHub's installation page. */
  | "manage_installation"
  /** Re-link the admin's own GitHub account (personal installations). */
  | "relink_github"
  /** The Team already has a tree — reload the page. */
  | "reload"
  | "retry";

export type CreateFailure = {
  code: string | null;
  message: string;
  action: CreateFailureAction;
};

/**
 * Plain-language copy for every documented initializer failure. Keys are the
 * Server's machine `code`. Statuses with no code are handled in
 * `describeCreateFailure`.
 */
const CREATE_FAILURE_COPY: Record<string, { message: string; action: CreateFailureAction }> = {
  no_installation: {
    message: "GitHub isn't connected for this team yet. Connect it, and the tree will be created right after.",
    action: "connect_github",
  },
  suspended: {
    message: "This team's GitHub App installation is suspended. Re-enable it on GitHub, then try again.",
    action: "manage_installation",
  },
  not_configured: {
    message: "GitHub isn't set up on this First Tree server yet. Ask whoever runs this server to finish the setup.",
    action: "retry",
  },
  installation_permissions_insufficient: {
    message:
      "First Tree's GitHub App needs Administration, Contents, and Workflows write access to create the tree. Accept the updated permissions on GitHub, then try again.",
    action: "manage_installation",
  },
  context_tree_repo_owned_by_other_org: {
    message:
      "The repo name this team would use already belongs to another team's Context Tree. Rename this team, or connect an existing repo in Settings.",
    action: "retry",
  },
  context_tree_repo_access_required: {
    message:
      "The Context Tree repo exists, but First Tree's GitHub App can't access it yet. Grant the App access to the repo on GitHub, then try again.",
    action: "manage_installation",
  },
  repo_unavailable: {
    message:
      "First Tree couldn't create or reach the Context Tree repo with the current GitHub App installation. Update the App's repository access on GitHub, then try again.",
    action: "manage_installation",
  },
  context_tree_repo_account_mismatch: {
    message:
      "GitHub is connected through a personal account, so the repo must be created by that same account. Sign in to First Tree with the GitHub account that installed the App, or install it on a GitHub organization.",
    action: "relink_github",
  },
  github_user_token_required: {
    message:
      "GitHub is connected through a personal account, so First Tree creates the repo with your own GitHub authorization, and it isn't available right now. Reconnect GitHub in your account settings, then try again.",
    action: "relink_github",
  },
  refresh_failed: {
    message: "Your GitHub session has expired. Reconnect GitHub in your account settings, then try again.",
    action: "relink_github",
  },
  upstream: {
    message: "Couldn't reach GitHub just now. Try again in a moment.",
    action: "retry",
  },
};

const GENERIC_FAILURE = "Couldn't create the Context Tree. Try again in a moment.";

export function describeCreateFailure(err: unknown): CreateFailure {
  if (!(err instanceof ApiError)) {
    return { code: null, message: GENERIC_FAILURE, action: "retry" };
  }
  const known = err.code ? CREATE_FAILURE_COPY[err.code] : undefined;
  if (known) return { code: err.code ?? null, ...known };
  if (err.status === 409) {
    // The "already configured" conflict carries no code: a tree was bound
    // (another admin, another tab) after this page loaded.
    return { code: null, message: "This team already has a Context Tree. Reload to see it.", action: "reload" };
  }
  if (err.status === 403) {
    return { code: null, message: "Only Team admins can create a Context Tree.", action: "reload" };
  }
  if (err.status === 404) {
    return {
      code: null,
      message: "Context Tree creation isn't available for this team on this server. Reload and try again.",
      action: "reload",
    };
  }
  if (err.status === 503) {
    return { code: null, message: "GitHub isn't available right now. Try again in a moment.", action: "retry" };
  }
  return { code: err.code ?? null, message: GENERIC_FAILURE, action: "retry" };
}

// ── Resume marker ───────────────────────────────────────────────────────
//
// Installing or updating the GitHub App can leave this tab (popup blocked →
// full-page redirect back to /context). The marker lets the page pick the
// create flow back up on return instead of making the admin click again.

const INTENT_STORAGE_KEY = "context:create-tree-intent";
const INTENT_TTL_MS = 30 * 60 * 1000;

export function rememberCreateTreeIntent(organizationId: string): void {
  window.sessionStorage.setItem(INTENT_STORAGE_KEY, JSON.stringify({ organizationId, startedAt: Date.now() }));
}

export function hasCreateTreeIntent(organizationId: string | null): boolean {
  if (!organizationId || typeof window === "undefined") return false;
  const raw = window.sessionStorage.getItem(INTENT_STORAGE_KEY);
  if (!raw) return false;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    clearCreateTreeIntent();
    return false;
  }
  if (
    typeof value !== "object" ||
    value === null ||
    !("organizationId" in value) ||
    !("startedAt" in value) ||
    typeof value.startedAt !== "number" ||
    Date.now() - value.startedAt > INTENT_TTL_MS
  ) {
    clearCreateTreeIntent();
    return false;
  }
  return value.organizationId === organizationId;
}

/**
 * Drop the marker. With `organizationId`, only that Team's marker is dropped,
 * so a create that finishes after a Team switch leaves the new Team's alone.
 */
export function clearCreateTreeIntent(organizationId?: string): void {
  if (typeof window === "undefined") return;
  if (organizationId !== undefined && storedIntentOrganizationId() !== organizationId) return;
  window.sessionStorage.removeItem(INTENT_STORAGE_KEY);
}

function storedIntentOrganizationId(): string | null {
  const raw = window.sessionStorage.getItem(INTENT_STORAGE_KEY);
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value === "object" && value !== null && "organizationId" in value) {
      return typeof value.organizationId === "string" ? value.organizationId : null;
    }
  } catch {
    // A corrupt marker belongs to no Team; `hasCreateTreeIntent` drops it.
    return null;
  }
  return null;
}

// ── First-content task ──────────────────────────────────────────────────

export type TreeSeedAgent = {
  uuid: string;
  displayName: string;
  /** How the Agent was picked — shown to the admin so the choice is never a mystery. */
  source: "team_agent" | "default_agent";
};

/**
 * Pick the Agent that writes the first nodes, deterministically:
 *
 *   1. The Team Agent assigned in Settings (`github_features.teamAgent`) — the
 *      one Agent the Team already named as its own.
 *   2. Otherwise the Server's new-chat default for this admin, with no cached
 *      preference: the admin's oldest active Agent in this Team, then the
 *      first addressable Team-visible Agent.
 *
 * Returns null when the Team has no usable Agent.
 */
export async function resolveTreeSeedAgent(organizationId: string): Promise<TreeSeedAgent | null> {
  // A failed read of the optional Team Agent setting should not block the
  // fallback; the task chat itself still validates the recipient.
  const features = await getGithubFeaturesSetting(organizationId).catch(() => null);
  const teamAgent = features?.teamAgent.agent;
  if (teamAgent) {
    return { uuid: teamAgent.uuid, displayName: teamAgent.displayName, source: "team_agent" };
  }
  const { agent } = await getNewChatDefaultCandidates({ cachedAgentId: null }, organizationId);
  if (!agent) return null;
  return { uuid: agent.uuid, displayName: agent.displayName, source: "default_agent" };
}

const MAX_LISTED_REPOS = 30;

export function teamCodeRepoNames(resources: readonly ResourceRow[]): string[] {
  return resources
    .filter((resource) => resource.type === "repo" && resource.status === "active")
    .map((resource) => resource.name)
    .sort((a, b) => a.localeCompare(b));
}

export const TREE_SEED_TOPIC = "Write the first Context Tree nodes";

export function buildTreeSeedTask(tree: Pick<InitializeContextTreeResponse, "htmlUrl" | "branch">, repos: string[]) {
  const listed = repos.slice(0, MAX_LISTED_REPOS);
  const more = repos.length - listed.length;
  const repoLines =
    listed.length > 0
      ? [
          "Code repos registered for this team:",
          ...listed.map((name) => `- ${name}`),
          ...(more > 0 ? [`- …and ${more} more`] : []),
        ]
      : [
          "This team has no code repos registered yet. Use the code repos in your workspace, or ask me which ones to read.",
        ];
  return [
    "We just created this team's Context Tree. Please write its first batch of content.",
    "",
    `Context Tree repo: ${tree.htmlUrl} (branch ${tree.branch})`,
    ...repoLines,
    "",
    "1. Read the code repos to learn what the team builds: structure, key decisions, conventions, and constraints.",
    "2. Use the context-tree-write Skill to draft the first nodes of the tree.",
    `3. Open a pull request with those nodes on the Context Tree repo. Don't push to ${tree.branch} directly; I'll review and merge it.`,
    "4. Reply here with the pull request link and a short summary of what you wrote.",
  ].join("\n");
}

export type TreeSeedOutcome =
  | { status: "sent"; chatId: string; agent: TreeSeedAgent }
  | { status: "no_agent" }
  | { status: "failed"; message: string };

/**
 * Ask the Team's Agent to write the first tree content through the ordinary
 * Web task-chat path (`POST /orgs/:orgId/chats`, mode `task`). Failures come
 * back as an outcome, not a throw: the tree already exists, so the page shows
 * the error next to a retry instead of treating creation as failed.
 */
export async function dispatchTreeSeedTask(
  organizationId: string,
  tree: Pick<InitializeContextTreeResponse, "htmlUrl" | "branch">,
): Promise<TreeSeedOutcome> {
  try {
    const agent = await resolveTreeSeedAgent(organizationId);
    if (!agent) return { status: "no_agent" };
    const repos = teamCodeRepoNames(await listTeamResourcesForOrg(organizationId));
    const created = await createMeTaskChat(
      {
        mode: "task",
        topic: TREE_SEED_TOPIC,
        initialRecipientAgentIds: [agent.uuid],
        initialRecipientNames: [],
        contextParticipantAgentIds: [],
        contextParticipantNames: [],
        initialMessage: { format: "text", content: buildTreeSeedTask(tree, repos), source: "web" },
      },
      organizationId,
    );
    return { status: "sent", chatId: created.chatId, agent };
  } catch (err) {
    return {
      status: "failed",
      message:
        err instanceof Error
          ? `Couldn't ask an Agent to write the first nodes: ${err.message}`
          : "Couldn't ask an Agent to write the first nodes.",
    };
  }
}
