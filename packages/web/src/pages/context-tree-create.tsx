import type { InitializeContextTreeResponse } from "@first-tree/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ExternalLink } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { initializeContextTree } from "../api/context-tree.js";
import { getGithubAppInstallation } from "../api/github-app.js";
import { setupCapabilitiesQueryKey } from "../api/setup-capabilities.js";
import { Button } from "../components/ui/button.js";
import { Panel, PanelBody } from "../components/ui/panel.js";
import {
  type CreateFailure,
  clearCreateTreeIntent,
  describeCreateFailure,
  dispatchTreeSeedTask,
  hasCreateTreeIntent,
  type InstallationReadiness,
  installationReadiness,
  rememberCreateTreeIntent,
  type TreeSeedOutcome,
} from "./context-tree-create-flow.js";
import { GithubAppInstallationPanel } from "./github-app-installation-panel.js";

/** Same cadence as the Settings → GitHub connect panel. */
const INSTALLATION_POLL_MS = 2000;

type CreatePhase = "idle" | "waiting" | "creating" | "failed";

export type CreatedContextTree = {
  tree: InitializeContextTreeResponse;
  seed: TreeSeedOutcome | { status: "pending" };
};

export type CreateContextTreeController = {
  phase: CreatePhase;
  /** Installation pre-check result while waiting; null until it loads. */
  readiness: InstallationReadiness | null;
  readinessError: string | null;
  failure: CreateFailure | null;
  /** GitHub's page for the bound installation, when one is known. */
  manageUrl: string | null;
  created: CreatedContextTree | null;
  start: () => void;
  cancel: () => void;
  retrySeed: () => void;
  dismissCreated: () => void;
};

/**
 * State for the admin-only "Create Context Tree" flow on the Context page.
 *
 *   idle → (click) waiting → creating → created
 *                    ↑  pre-check the Team's GitHub App installation; while it
 *                    │  is missing, suspended, or short on permissions the page
 *                    │  polls it and continues by itself once it is ready.
 *   failed ← any initializer error (copy per code); "Try again" re-enters waiting.
 *
 * A sessionStorage marker survives the full-page GitHub redirect, so returning
 * to /context resumes the flow without a second click.
 */
export function useCreateContextTree(organizationId: string | null, canCreate: boolean): CreateContextTreeController {
  const queryClient = useQueryClient();
  const [phase, setPhase] = useState<CreatePhase>(() =>
    canCreate && hasCreateTreeIntent(organizationId) ? "waiting" : "idle",
  );
  const [failure, setFailure] = useState<CreateFailure | null>(null);
  const [created, setCreated] = useState<CreatedContextTree | null>(null);
  const inFlight = useRef(false);
  const seedInFlight = useRef(false);

  // Resume after a redirect once the snapshot confirms the tree is still unbound.
  useEffect(() => {
    if (canCreate && phase === "idle" && !created && hasCreateTreeIntent(organizationId)) {
      setPhase("waiting");
    }
  }, [canCreate, created, organizationId, phase]);

  // The Team the page shows now. Async steps capture the Team they started
  // for, send every request to it, and skip their page updates once it is no
  // longer shown, so a create that finishes after a Team switch never changes
  // the new Team's page.
  const activeOrg = useRef(organizationId);
  // A switched Team starts over.
  useEffect(() => {
    if (activeOrg.current === organizationId) return;
    activeOrg.current = organizationId;
    inFlight.current = false;
    seedInFlight.current = false;
    setPhase("idle");
    setFailure(null);
    setCreated(null);
  }, [organizationId]);

  const installationQuery = useQuery({
    // Shared with Settings → GitHub and the embedded connect panel, so a
    // connect made there shows up here on the same poll.
    queryKey: ["github-app-installation", organizationId],
    queryFn: () => (organizationId ? getGithubAppInstallation(organizationId) : Promise.reject(new Error("no org"))),
    enabled: !!organizationId && canCreate && (phase === "waiting" || phase === "failed"),
    refetchInterval: phase === "waiting" ? INSTALLATION_POLL_MS : false,
  });
  const readiness = installationQuery.isSuccess ? installationReadiness(installationQuery.data ?? null) : null;

  // Sends the first-content task to the Team the tree was created for, even
  // when the admin has switched Teams meanwhile; only the page updates are
  // dropped then.
  const runSeed = useCallback(async (org: string, tree: InitializeContextTreeResponse) => {
    const shown = activeOrg.current === org;
    if (shown) {
      if (seedInFlight.current) return;
      seedInFlight.current = true;
      setCreated({ tree, seed: { status: "pending" } });
    }
    const outcome = await dispatchTreeSeedTask(org, tree);
    if (activeOrg.current !== org) return;
    seedInFlight.current = false;
    setCreated((current) => (current && current.tree.repo === tree.repo ? { tree, seed: outcome } : current));
  }, []);

  const create = useCallback(async () => {
    const org = organizationId;
    if (!org || inFlight.current) return;
    inFlight.current = true;
    setPhase("creating");
    setFailure(null);
    let tree: InitializeContextTreeResponse;
    try {
      tree = await initializeContextTree(org);
    } catch (err) {
      clearCreateTreeIntent(org);
      if (activeOrg.current !== org) return;
      inFlight.current = false;
      setFailure(describeCreateFailure(err));
      setPhase("failed");
      return;
    }
    clearCreateTreeIntent(org);
    // The tree exists whichever Team is shown now; refresh that Team's cached reads.
    void queryClient.invalidateQueries({ queryKey: ["context-tree-snapshot", org] });
    void queryClient.invalidateQueries({ queryKey: setupCapabilitiesQueryKey(org) });
    if (activeOrg.current === org) {
      inFlight.current = false;
      setPhase("idle");
    }
    await runSeed(org, tree);
  }, [organizationId, queryClient, runSeed]);

  useEffect(() => {
    if (canCreate && phase === "waiting" && readiness?.kind === "ready" && !installationQuery.isFetching) {
      void create();
    }
  }, [canCreate, create, installationQuery.isFetching, phase, readiness?.kind]);

  const start = useCallback(() => {
    if (!organizationId) return;
    rememberCreateTreeIntent(organizationId);
    setFailure(null);
    setPhase("waiting");
    // Re-read the installation rather than trusting a cached row.
    void queryClient.invalidateQueries({ queryKey: ["github-app-installation", organizationId] });
  }, [organizationId, queryClient]);

  const cancel = useCallback(() => {
    clearCreateTreeIntent();
    setFailure(null);
    setPhase("idle");
  }, []);

  const retrySeed = useCallback(() => {
    if (created && organizationId) void runSeed(organizationId, created.tree);
  }, [created, organizationId, runSeed]);

  const dismissCreated = useCallback(() => setCreated(null), []);

  const installation = installationQuery.data ?? null;
  return {
    phase,
    readiness,
    readinessError:
      installationQuery.error instanceof Error
        ? installationQuery.error.message
        : installationQuery.error
          ? "Couldn't check GitHub"
          : null,
    failure,
    manageUrl: installation?.manageUrl ?? null,
    created,
    start,
    cancel,
    retrySeed,
    dismissCreated,
  };
}

const PERMISSION_LABELS: Record<string, string> = {
  administration: "Administration",
  contents: "Contents",
  workflows: "Workflows",
};

/**
 * The create entry inside the Context page's "no tree yet" state. Rendered for
 * Team admins only; members keep the "ask an admin" copy.
 */
export function CreateContextTreeSection({ controller }: { controller: CreateContextTreeController }) {
  const { phase, readiness, readinessError, failure, manageUrl, start, cancel } = controller;

  if (phase === "idle") {
    return (
      <div className="flex flex-col" style={{ gap: "var(--sp-3)" }} data-context-tree-create="idle">
        <div className="flex flex-wrap items-center" style={{ gap: "var(--sp-3)" }}>
          <Button type="button" variant="cta" size="sm" onClick={start}>
            Create Context Tree
          </Button>
          <Button asChild type="button" variant="link" className="h-auto p-0" style={{ color: "var(--fg-3)" }}>
            <Link to="/settings/context#binding">Use an existing repo instead</Link>
          </Button>
        </div>
        <span className="text-label" style={{ color: "var(--fg-3)" }}>
          First Tree creates a private GitHub repo for the tree, then asks your Team's Agent to read your code repos and
          open a pull request with the first nodes for you to review.
        </span>
      </div>
    );
  }

  if (phase === "creating") {
    return (
      <div className="flex flex-col" style={{ gap: "var(--sp-2)" }} data-context-tree-create="creating">
        <div>
          <Button type="button" variant="cta" size="sm" disabled>
            Creating Context Tree…
          </Button>
        </div>
        <span role="status" className="text-label" style={{ color: "var(--fg-3)" }}>
          Creating a private repo on GitHub and writing its first files.
        </span>
      </div>
    );
  }

  if (phase === "failed" && failure) {
    return (
      <div className="flex flex-col" style={{ gap: "var(--sp-3)" }} data-context-tree-create="failed">
        <div role="alert" className="text-body" style={{ color: "var(--state-error)" }}>
          {failure.message}
        </div>
        <div className="flex flex-wrap items-center" style={{ gap: "var(--sp-2)" }}>
          {failure.action === "manage_installation" && manageUrl ? (
            <GithubLinkButton href={manageUrl}>Open on GitHub</GithubLinkButton>
          ) : null}
          {failure.action === "relink_github" ? (
            <Button asChild type="button" variant="outline" size="sm">
              <Link to="/settings/account">Account settings</Link>
            </Button>
          ) : null}
          {failure.action === "reload" ? (
            <Button type="button" variant="outline" size="sm" onClick={() => window.location.reload()}>
              Reload
            </Button>
          ) : (
            <Button type="button" variant="outline" size="sm" onClick={start}>
              {failure.action === "connect_github" ? "Connect GitHub" : "Try again"}
            </Button>
          )}
          <Button type="button" variant="ghost" size="sm" onClick={cancel}>
            Cancel
          </Button>
        </div>
      </div>
    );
  }

  // phase === "waiting": pre-check the installation, or wait for it to be ready.
  return (
    <div className="flex flex-col" style={{ gap: "var(--sp-3)" }} data-context-tree-create="waiting">
      <WaitingStep readiness={readiness} readinessError={readinessError} />
      <div>
        <Button type="button" variant="ghost" size="sm" onClick={cancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function WaitingStep({
  readiness,
  readinessError,
}: {
  readiness: InstallationReadiness | null;
  readinessError: string | null;
}) {
  if (readinessError) {
    return (
      <div role="alert" className="text-body" style={{ color: "var(--state-error)" }}>
        Couldn't check this team's GitHub connection: {readinessError}
      </div>
    );
  }
  if (!readiness || readiness.kind === "ready") {
    return (
      <span role="status" className="text-label" style={{ color: "var(--fg-3)" }}>
        Checking GitHub…
      </span>
    );
  }
  if (readiness.kind === "missing") {
    return (
      <div className="flex flex-col" style={{ gap: "var(--sp-3)" }}>
        <span className="text-body" style={{ color: "var(--fg-2)" }}>
          Connect GitHub first. The tree is created as soon as the connection is ready.
        </span>
        {/* The Settings → GitHub connect panel, unchanged: install opens a new
            tab; a blocked popup redirects and returns here to /context. */}
        <GithubAppInstallationPanel initiallyOpen fullRedirectNext="/context" />
      </div>
    );
  }
  if (readiness.kind === "suspended") {
    return (
      <div className="flex flex-col" style={{ gap: "var(--sp-2)" }}>
        <span className="text-body" style={{ color: "var(--fg-2)" }}>
          This team's GitHub App installation is suspended. Re-enable it on GitHub; this page continues by itself.
        </span>
        <div>
          <GithubLinkButton href={readiness.manageUrl}>Open on GitHub</GithubLinkButton>
        </div>
      </div>
    );
  }
  const missing = readiness.missing.map((name) => PERMISSION_LABELS[name] ?? name).join(", ");
  return (
    <div className="flex flex-col" style={{ gap: "var(--sp-2)" }}>
      <span className="text-body" style={{ color: "var(--fg-2)" }}>
        First Tree's GitHub App needs write access to {missing} to create the tree. Accept the updated permissions on
        GitHub; this page continues by itself.
      </span>
      <div>
        <GithubLinkButton href={readiness.manageUrl}>Review permissions on GitHub</GithubLinkButton>
      </div>
    </div>
  );
}

function GithubLinkButton({ href, children }: { href: string; children: string }) {
  return (
    <Button asChild type="button" variant="outline" size="sm">
      <a href={href} target="_blank" rel="noreferrer">
        {children}
        <ExternalLink className="h-3 w-3" aria-hidden />
      </a>
    </Button>
  );
}

/**
 * Shown above the page once the tree exists. It outlives the "no tree yet"
 * state (the snapshot flips to bound underneath it) so the admin keeps the repo
 * link and the first-content task status.
 */
export function ContextTreeCreatedNotice({ controller }: { controller: CreateContextTreeController }) {
  const navigate = useNavigate();
  const { created, retrySeed, dismissCreated } = controller;
  if (!created) return null;
  const { tree, seed } = created;
  return (
    <Panel>
      <PanelBody>
        <div className="flex items-start text-body" style={{ gap: "var(--sp-2)", color: "var(--fg-2)" }}>
          <CheckCircle2 aria-hidden size={18} style={{ color: "var(--success)" }} />
          <div className="flex min-w-0 flex-col" style={{ gap: "var(--sp-2)" }} data-context-tree-created={seed.status}>
            <div className="font-semibold" style={{ color: "var(--fg)" }}>
              Context Tree created
            </div>
            <a
              href={tree.htmlUrl}
              target="_blank"
              rel="noreferrer"
              className="text-label inline-flex items-center"
              style={{ gap: "var(--sp-1)", color: "var(--fg-2)", overflowWrap: "anywhere" }}
            >
              {tree.htmlUrl.replace(/^https:\/\//, "")}
              <ExternalLink className="h-3 w-3" aria-hidden />
            </a>
            <SeedStatus seed={seed} />
            <div className="flex flex-wrap items-center" style={{ gap: "var(--sp-2)" }}>
              {seed.status === "sent" ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => navigate(`/?c=${encodeURIComponent(seed.chatId)}`)}
                >
                  Open the task
                </Button>
              ) : null}
              {seed.status === "failed" ? (
                <Button type="button" variant="outline" size="sm" onClick={retrySeed}>
                  Try again
                </Button>
              ) : null}
              {seed.status !== "pending" ? (
                <Button type="button" variant="ghost" size="sm" onClick={dismissCreated}>
                  Dismiss
                </Button>
              ) : null}
            </div>
          </div>
        </div>
      </PanelBody>
    </Panel>
  );
}

function SeedStatus({ seed }: { seed: CreatedContextTree["seed"] }) {
  if (seed.status === "pending") {
    return (
      <span role="status" className="text-label" style={{ color: "var(--fg-3)" }}>
        Asking your Team's Agent to write the first nodes…
      </span>
    );
  }
  if (seed.status === "sent") {
    return (
      <span className="text-label" style={{ color: "var(--fg-3)" }}>
        {seed.agent.displayName} is reading your code repos and will open a pull request on the tree with the first
        nodes for you to review.{" "}
        {seed.agent.source === "team_agent"
          ? "It's this team's Team Agent."
          : "It's your default Agent; set a Team Agent in Settings to pick another."}
      </span>
    );
  }
  if (seed.status === "no_agent") {
    return (
      <span className="text-label" style={{ color: "var(--fg-3)" }}>
        No Agent is available to write the first nodes yet. Create one, then ask it to use the context-tree-write Skill
        on this repo.
      </span>
    );
  }
  return (
    <span role="alert" className="text-label" style={{ color: "var(--state-error)" }}>
      {seed.message}
    </span>
  );
}
