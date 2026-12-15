// @vitest-environment happy-dom

import type { OrgContextTreeOutput, OrgSourceReposOutput, TeamSetupCapabilities } from "@first-tree/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const authMock = vi.hoisted(() => ({
  value: {
    role: "admin" as "admin" | "member",
    organizationId: "org-1" as string | null,
    currentOrgHasUsableAgent: true,
    onboardingDismissedAt: null as string | null,
    onboardingCompletedAt: null as string | null,
    meLoaded: true,
  },
}));

const settingsMocks = vi.hoisted(() => ({
  getContextTreeSetting: vi.fn(),
  getRawContextTreeSetting: vi.fn(),
  getSourceReposSetting: vi.fn(),
  putContextTreeSetting: vi.fn(),
  putSourceReposSetting: vi.fn(),
}));

const contextApiMocks = vi.hoisted(() => ({
  getContextTreeSnapshot: vi.fn(),
  initializeContextTree: vi.fn(),
}));

const githubAppMocks = vi.hoisted(() => ({
  getGithubAppInstallation: vi.fn(),
}));

const gitlabConnectionMocks = vi.hoisted(() => ({
  gitlabConnectionsQueryKey: (organizationId: string | null) => ["gitlab-connections", organizationId] as const,
  listGitlabConnectionsAt: vi.fn(),
}));

const viewportMock = vi.hoisted(() => ({
  value: "xl" as "xl" | "md" | "narrow",
}));

const setupCapabilitiesMocks = vi.hoisted(() => ({
  setupCapabilitiesQueryKey: (organizationId: string | null) => ["setup-capabilities", organizationId] as const,
  getTeamSetupCapabilitiesAt: vi.fn(),
}));

vi.mock("../../auth/auth-context.js", () => ({
  useAuth: () => authMock.value,
}));

vi.mock("../../api/org-settings.js", () => settingsMocks);

vi.mock("../../api/context-tree.js", () => contextApiMocks);

vi.mock("../../api/github-app.js", () => githubAppMocks);

vi.mock("../../api/gitlab-connections.js", () => gitlabConnectionMocks);

vi.mock("../../api/setup-capabilities.js", () => setupCapabilitiesMocks);

vi.mock("../../hooks/use-viewport.js", () => ({
  useWorkspaceViewport: () => viewportMock.value,
}));

const NOW = "2026-05-28T12:00:00.000Z";

function teamSetupCapabilities(): TeamSetupCapabilities {
  return {
    organizationId: "org-1",
    repositoryAutomation: {
      providers: [
        {
          provider: "github",
          adoption: "enabled",
          health: "ready",
          blockers: [],
          observedAt: NOW,
        },
        {
          provider: "gitlab",
          adoption: "available",
          health: "not_observed",
          blockers: [],
          observedAt: NOW,
        },
      ],
    },
    contextTree: {
      binding: {
        state: "bound",
        provider: "github",
        repo: "https://github.com/acme/context-tree.git",
        branch: "main",
      },
      blockers: [],
    },
  };
}

function contextTree(overrides: Partial<OrgContextTreeOutput> = {}): OrgContextTreeOutput {
  return {
    ...(overrides.provider ? { provider: overrides.provider } : {}),
    repo: overrides.repo ?? "https://github.com/acme/context",
    branch: overrides.branch ?? "main",
  };
}

function sourceRepos(overrides: Partial<OrgSourceReposOutput> = {}): OrgSourceReposOutput {
  return {
    repos: overrides.repos ?? [
      { url: "https://github.com/acme/web", defaultBranch: "main" },
      { url: "https://github.com/acme/api" },
    ],
  };
}

function createClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnWindowFocus: false },
      mutations: { retry: false },
    },
  });
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function renderDom(
  element: ReactElement,
  route = "/settings/context",
  queryClient = createClient(),
): Promise<{ container: HTMLElement; root: Root }> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[route]}>
        <QueryClientProvider client={queryClient}>
          <Routes>
            <Route path="/settings/*" element={element}>
              <Route path="account" element={<div>Account child</div>} />
              <Route path="context" element={<div>Settings child</div>} />
              <Route path="repositories" element={<div>Repositories child</div>} />
              <Route path="integrations/*" element={<div>Integrations child</div>} />
            </Route>
          </Routes>
        </QueryClientProvider>
      </MemoryRouter>,
    );
  });
  await flush();
  return { container, root };
}

async function waitForCondition(predicate: () => boolean, message: string, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await flush();
  }
  throw new Error(message);
}

beforeEach(() => {
  document.body.innerHTML = "";
  vi.clearAllMocks();
  authMock.value = {
    role: "admin",
    organizationId: "org-1",
    currentOrgHasUsableAgent: true,
    onboardingDismissedAt: null,
    onboardingCompletedAt: null,
    meLoaded: true,
  };
  viewportMock.value = "xl";
  setupCapabilitiesMocks.getTeamSetupCapabilitiesAt.mockResolvedValue(teamSetupCapabilities());
  settingsMocks.getContextTreeSetting.mockResolvedValue(contextTree());
  settingsMocks.getRawContextTreeSetting.mockResolvedValue(contextTree());
  gitlabConnectionMocks.listGitlabConnectionsAt.mockResolvedValue([]);
  githubAppMocks.getGithubAppInstallation.mockResolvedValue({
    installationId: 42,
    accountLogin: "acme",
    accountType: "Organization",
    accountGithubId: 12345,
    repositorySelection: "selected",
    permissions: { metadata: "read", pull_requests: "write" },
    events: ["pull_request"],
    suspended: false,
    manageUrl: "https://github.com/organizations/acme/settings/installations/42",
    createdAt: NOW,
    updatedAt: NOW,
  });
  settingsMocks.putContextTreeSetting.mockImplementation(async (_id: string, body: Partial<OrgContextTreeOutput>) =>
    contextTree(body),
  );
  contextApiMocks.initializeContextTree.mockResolvedValue({
    repo: "https://github.com/acme/acme-context-tree.git",
    htmlUrl: "https://github.com/acme/acme-context-tree",
    branch: "main",
    nodePath: "NODE.md",
  });
  contextApiMocks.getContextTreeSnapshot.mockResolvedValue({
    snapshotStatus: "active",
  });
  settingsMocks.getSourceReposSetting.mockResolvedValue(sourceRepos());
  settingsMocks.putSourceReposSetting.mockImplementation(async (_id: string, body: Partial<OrgSourceReposOutput>) =>
    sourceRepos(body),
  );
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("settings panels", () => {
  it("renders the flat desktop IA and preserves the narrow navigation shape", async () => {
    const { SettingsLayout } = await import("../settings.js");

    const desktop = await renderDom(<SettingsLayout />, "/settings/integrations/github");
    expect(desktop.container.textContent).not.toContain("PERSONAL");
    expect(desktop.container.textContent).not.toContain("TEAM");
    const desktopLinks = [...desktop.container.querySelectorAll<HTMLAnchorElement>("aside a")].map(
      (link) => link.textContent,
    );
    expect(desktopLinks).toEqual([
      "Account",
      "Getting Started",
      "Computers",
      "Repositories",
      "Context Tree",
      "Resources",
      "GitHub & GitLab",
    ]);
    expect(desktop.container.textContent).toContain("Integrations child");
    await act(async () => desktop.root.unmount());

    const account = await renderDom(<SettingsLayout />, "/settings/account");
    expect(account.container.textContent).toContain("Manage your profile and ways to sign in.");
    expect(account.container.textContent).toContain("Account child");
    await act(async () => account.root.unmount());

    authMock.value = { ...authMock.value, role: "member", onboardingCompletedAt: NOW };
    viewportMock.value = "narrow";
    const narrow = await renderDom(<SettingsLayout />);
    expect(narrow.container.querySelector("aside")).toBeNull();
    expect(narrow.container.textContent).toContain("PERSONAL");
    expect(narrow.container.textContent).toContain("Computers");
    expect(narrow.container.textContent).toContain("Repositories");
    expect(narrow.container.textContent).toContain("Context Tree");
    expect(narrow.container.textContent).toContain("TEAM");
    expect(narrow.container.textContent).toContain("GitHub & GitLab");
    expect(narrow.container.textContent).not.toContain("Getting Started");
    expect(narrow.container.querySelector('a[href="/settings/setup"]')).toBeNull();
    await act(async () => narrow.root.unmount());

    viewportMock.value = "xl";
    const completedDesktop = await renderDom(<SettingsLayout />, "/settings/setup");
    expect(completedDesktop.container.querySelector('aside a[href="/settings/setup"]')).not.toBeNull();
    expect(completedDesktop.container.textContent).toContain("Getting Started");
    const setupHeading = completedDesktop.container.querySelector("h1");
    expect(setupHeading?.textContent).toBe("Getting Started");
    expect(setupHeading?.classList.contains("sr-only")).toBe(true);
    await act(async () => completedDesktop.root.unmount());

    authMock.value = { ...authMock.value, meLoaded: false };
    const unloaded = await renderDom(<SettingsLayout />);
    expect(unloaded.container.textContent).toBe("");
    await act(async () => unloaded.root.unmount());

    authMock.value = { ...authMock.value, meLoaded: true };
    viewportMock.value = "xl";
    const repositories = await renderDom(<SettingsLayout />, "/settings/repositories");
    const pageHeading = repositories.container.querySelector("h1");
    expect(pageHeading?.textContent).toBe("Repositories");
    expect(pageHeading?.classList.contains("sr-only")).toBe(true);
    expect(repositories.container.textContent).toContain("Repositories child");
    await act(async () => repositories.root.unmount());
  });

  it("marks desktop Getting Started only for role-actionable Team or personal attention", async () => {
    const { SettingsLayout } = await import("../settings.js");
    const blocked = teamSetupCapabilities();
    const blockedGithub = blocked.repositoryAutomation.providers[0];
    if (!blockedGithub) throw new Error("Expected GitHub capability");
    blockedGithub.health = "degraded";
    blockedGithub.blockers = [
      {
        code: "github_app_suspended",
        resolutionOwner: "admin",
        actionKind: "manage_github_installation",
      },
    ];
    setupCapabilitiesMocks.getTeamSetupCapabilitiesAt.mockResolvedValueOnce(blocked);

    const admin = await renderDom(<SettingsLayout />, "/settings/account");
    await waitForCondition(
      () => admin.container.querySelector("[data-setup-attention]") !== null,
      "Expected Setup attention after the Team projection loads",
    );
    const adminSetupLink = admin.container.querySelector<HTMLAnchorElement>('aside a[href="/settings/setup"]');
    expect(adminSetupLink?.getAttribute("aria-label")).toBe("Getting Started — Needs you");
    expect(setupCapabilitiesMocks.getTeamSetupCapabilitiesAt).toHaveBeenCalledWith("org-1");
    await act(async () => admin.root.unmount());

    authMock.value = { ...authMock.value, role: "member" };
    const member = await renderDom(<SettingsLayout />, "/settings/account");
    expect(member.container.querySelector("[data-setup-attention]")).toBeNull();
    expect(member.container.querySelector('aside a[href="/settings/setup"]')?.getAttribute("aria-label")).toBeNull();
    expect(setupCapabilitiesMocks.getTeamSetupCapabilitiesAt).toHaveBeenCalledTimes(1);
    await act(async () => member.root.unmount());

    authMock.value = { ...authMock.value, role: "admin" };
    const optional = teamSetupCapabilities();
    const optionalGitlab = optional.repositoryAutomation.providers[1];
    if (!optionalGitlab) throw new Error("Expected GitLab capability");
    optionalGitlab.blockers = [
      {
        code: "gitlab_webhook_not_seen",
        resolutionOwner: "admin",
        actionKind: "configure_gitlab_webhook",
      },
    ];
    setupCapabilitiesMocks.getTeamSetupCapabilitiesAt.mockResolvedValueOnce(optional);
    const optionalAdmin = await renderDom(<SettingsLayout />, "/settings/account");
    await waitForCondition(
      () => setupCapabilitiesMocks.getTeamSetupCapabilitiesAt.mock.calls.length === 2,
      "Expected optional Team projection to load",
    );
    expect(optionalAdmin.container.querySelector("[data-setup-attention]")).toBeNull();
    await act(async () => optionalAdmin.root.unmount());

    authMock.value = { ...authMock.value, role: "member", currentOrgHasUsableAgent: false };
    const personal = await renderDom(<SettingsLayout />, "/settings/account");
    expect(personal.container.querySelector("[data-setup-attention]")).not.toBeNull();
    expect(setupCapabilitiesMocks.getTeamSetupCapabilitiesAt).toHaveBeenCalledTimes(2);
    await act(async () => personal.root.unmount());
  });

  it("marks desktop Setup for an unavailable bound Context Tree snapshot without another blocker", async () => {
    const { SettingsLayout } = await import("../settings.js");
    contextApiMocks.getContextTreeSnapshot.mockResolvedValueOnce({
      snapshotStatus: "unavailable",
    });

    const admin = await renderDom(<SettingsLayout />, "/settings/account");
    await waitForCondition(
      () => admin.container.querySelector("[data-setup-attention]") !== null,
      "Expected Setup attention after the bound Context Tree snapshot becomes unavailable",
    );

    expect(contextApiMocks.getContextTreeSnapshot).toHaveBeenCalledWith("org-1", "7d");
    expect(admin.container.querySelector('aside a[href="/settings/setup"]')?.getAttribute("aria-label")).toBe(
      "Getting Started — Needs you",
    );
    await act(async () => admin.root.unmount());
  });

  it.each([
    "gitlab_authentication_required",
    "gitlab_origin_not_authorized",
    "gitlab_dns_unavailable",
    "gitlab_address_not_authorized",
    "gitlab_egress_denied",
  ] as const)("does not mark non-actionable GitLab Web Context as admin setup attention for %s", async (reason) => {
    const { SettingsLayout } = await import("../settings.js");
    const capabilities = teamSetupCapabilities();
    capabilities.contextTree.binding = {
      state: "bound",
      provider: "gitlab",
      repo: "https://gitlab.example/acme/context-tree.git",
      branch: "main",
    };
    setupCapabilitiesMocks.getTeamSetupCapabilitiesAt.mockResolvedValueOnce(capabilities);
    contextApiMocks.getContextTreeSnapshot.mockResolvedValueOnce({
      snapshotStatus: "unavailable",
      provider: "gitlab",
      contentAvailability: {
        status: "unavailable",
        accessMode: "anonymous",
        reason,
      },
    });

    const admin = await renderDom(<SettingsLayout />, "/settings/account");
    await waitForCondition(
      () => contextApiMocks.getContextTreeSnapshot.mock.calls.length === 1,
      "Expected the non-actionable GitLab Context Tree snapshot to load",
    );

    expect(admin.container.querySelector("[data-setup-attention]")).toBeNull();
    await act(async () => admin.root.unmount());
  });

  it("ignores cached unavailable snapshots when the current owner facts are unbound or failed", async () => {
    const { SettingsLayout } = await import("../settings.js");
    const snapshotKey = ["context-tree-snapshot", "org-1", "7d", false] as const;
    const unbound = teamSetupCapabilities();
    unbound.contextTree.binding = { state: "unbound" };
    setupCapabilitiesMocks.getTeamSetupCapabilitiesAt.mockResolvedValueOnce(unbound);
    const unboundClient = createClient();
    unboundClient.setQueryData(snapshotKey, { snapshotStatus: "unavailable" });

    const unboundAdmin = await renderDom(<SettingsLayout />, "/settings/account", unboundClient);
    await waitForCondition(
      () => setupCapabilitiesMocks.getTeamSetupCapabilitiesAt.mock.calls.length === 1,
      "Expected the unbound Team projection to load",
    );
    expect(unboundAdmin.container.querySelector("[data-setup-attention]")).toBeNull();
    expect(contextApiMocks.getContextTreeSnapshot).not.toHaveBeenCalled();
    await act(async () => unboundAdmin.root.unmount());

    setupCapabilitiesMocks.getTeamSetupCapabilitiesAt.mockRejectedValueOnce(new Error("projection failed"));
    const failedProjectionClient = createClient();
    failedProjectionClient.setQueryData(snapshotKey, { snapshotStatus: "unavailable" });
    const failedProjectionAdmin = await renderDom(<SettingsLayout />, "/settings/account", failedProjectionClient);
    await waitForCondition(
      () => setupCapabilitiesMocks.getTeamSetupCapabilitiesAt.mock.calls.length === 2,
      "Expected the failed Team projection read",
    );
    expect(failedProjectionAdmin.container.querySelector("[data-setup-attention]")).toBeNull();
    expect(contextApiMocks.getContextTreeSnapshot).not.toHaveBeenCalled();
    await act(async () => failedProjectionAdmin.root.unmount());

    setupCapabilitiesMocks.getTeamSetupCapabilitiesAt.mockResolvedValueOnce(teamSetupCapabilities());
    contextApiMocks.getContextTreeSnapshot.mockRejectedValueOnce(new Error("snapshot failed"));
    const failedSnapshotAdmin = await renderDom(<SettingsLayout />, "/settings/account");
    await waitForCondition(
      () => contextApiMocks.getContextTreeSnapshot.mock.calls.length === 1,
      "Expected the failed Context Tree snapshot read",
    );
    expect(failedSnapshotAdmin.container.querySelector("[data-setup-attention]")).toBeNull();
    await act(async () => failedSnapshotAdmin.root.unmount());
  });

  it("ignores cached Team attention after the current projection read fails", async () => {
    const { SettingsLayout } = await import("../settings.js");
    const cached = teamSetupCapabilities();
    const cachedGithub = cached.repositoryAutomation.providers[0];
    if (!cachedGithub) throw new Error("Expected GitHub capability");
    cachedGithub.health = "degraded";
    cachedGithub.blockers = [
      {
        code: "github_app_suspended",
        resolutionOwner: "admin",
        actionKind: "manage_github_installation",
      },
    ];
    const queryClient = createClient();
    queryClient.setQueryData(["setup-capabilities", "org-1"], cached);
    setupCapabilitiesMocks.getTeamSetupCapabilitiesAt.mockRejectedValueOnce(new Error("projection failed"));

    const admin = await renderDom(<SettingsLayout />, "/settings/account", queryClient);
    await waitForCondition(
      () => setupCapabilitiesMocks.getTeamSetupCapabilitiesAt.mock.calls.length === 1,
      "Expected the cached Team projection to be rechecked",
    );
    await flush();

    expect(admin.container.querySelector("[data-setup-attention]")).toBeNull();
    await act(async () => admin.root.unmount());
  });

  it("uses the preview pathname override for desktop and narrow navigation state", async () => {
    const { SettingsLayout } = await import("../settings.js");

    const desktop = await renderDom(
      <SettingsLayout activePathname="/settings/repositories" />,
      "/settings/integrations",
    );
    const desktopRepositories = desktop.container.querySelector<HTMLSpanElement>(
      'aside a[href="/settings/repositories"] span',
    );
    const desktopIntegrations = desktop.container.querySelector<HTMLSpanElement>(
      'aside a[href="/settings/integrations"] span',
    );
    expect(desktopRepositories?.classList.contains("font-medium")).toBe(true);
    expect(desktopRepositories?.style.background).toBe("var(--bg-hover)");
    expect(desktopIntegrations?.classList.contains("font-medium")).toBe(false);
    expect(desktopIntegrations?.style.background).toBe("transparent");
    await act(async () => desktop.root.unmount());

    viewportMock.value = "narrow";
    const narrow = await renderDom(
      <SettingsLayout activePathname="/settings/repositories" />,
      "/settings/integrations",
    );
    const narrowRepositories = narrow.container.querySelector<HTMLSpanElement>(
      'nav a[href="/settings/repositories"] span',
    );
    const narrowIntegrations = narrow.container.querySelector<HTMLSpanElement>(
      'nav a[href="/settings/integrations"] span',
    );
    expect(narrowRepositories?.classList.contains("font-medium")).toBe(true);
    expect(narrowRepositories?.style.background).toBe("var(--bg-hover)");
    expect(narrowIntegrations?.classList.contains("font-medium")).toBe(false);
    expect(narrowIntegrations?.style.background).toBe("transparent");
    await act(async () => narrow.root.unmount());
  });
});
