// @vitest-environment happy-dom

import type { ContextTreeSnapshot, GithubAppInstallationOutput } from "@first-tree/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../api/client.js";
import { MOCK_CONTEXT_SNAPSHOT } from "../context-preview-mock.js";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const contextApiMocks = vi.hoisted(() => ({
  getContextTreeSnapshot: vi.fn(),
  initializeContextTree: vi.fn(),
}));
const githubAppMocks = vi.hoisted(() => ({ getGithubAppInstallation: vi.fn() }));
const orgSettingsMocks = vi.hoisted(() => ({ getGithubFeaturesSetting: vi.fn() }));
const agentApiMocks = vi.hoisted(() => ({ getNewChatDefaultCandidates: vi.fn() }));
const resourceApiMocks = vi.hoisted(() => ({ listTeamResourcesForOrg: vi.fn() }));
const meChatMocks = vi.hoisted(() => ({ createMeTaskChat: vi.fn() }));
const panelMock = vi.hoisted(() => ({ props: [] as Array<Record<string, unknown>> }));
const authMock = vi.hoisted(() => ({
  value: { organizationId: "org-1" as string | null, role: "admin" as "admin" | "member" | null },
}));

vi.mock("../../api/context-tree.js", () => contextApiMocks);
vi.mock("../../api/github-app.js", () => githubAppMocks);
vi.mock("../../api/org-settings.js", () => orgSettingsMocks);
vi.mock("../../api/agents.js", () => agentApiMocks);
vi.mock("../../api/resources.js", () => resourceApiMocks);
vi.mock("../../api/me-chats.js", () => meChatMocks);
vi.mock("../../api/gitlab-connections.js", () => ({
  gitlabConnectionsQueryKey: (organizationId: string | null) => ["gitlab-connections", organizationId] as const,
  listGitlabConnectionsAt: vi.fn().mockResolvedValue([]),
}));
vi.mock("../../auth/auth-context.js", () => ({ useAuth: () => authMock.value }));
// The connect panel is Settings → GitHub's own, tested there; here we only
// check it is offered with the /context return path.
vi.mock("../github-app-installation-panel.js", () => ({
  GithubAppInstallationPanel: (props: Record<string, unknown>) => {
    panelMock.props.push(props);
    return <div data-testid="github-connect-panel">GitHub connect panel</div>;
  },
}));

const TREE = {
  repo: "https://github.com/acme/acme-1a2b3c4d-context-tree.git",
  htmlUrl: "https://github.com/acme/acme-1a2b3c4d-context-tree",
  branch: "main" as const,
  nodePath: "NODE.md" as const,
};

function installation(overrides: Partial<GithubAppInstallationOutput> = {}): GithubAppInstallationOutput {
  return {
    installationId: 42,
    accountType: "Organization",
    accountLogin: "acme",
    accountGithubId: 7,
    permissions: { administration: "write", contents: "write", workflows: "write", metadata: "read" },
    events: [],
    suspended: false,
    manageUrl: "https://github.com/organizations/acme/settings/installations/42",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function unboundSnapshot(): ContextTreeSnapshot {
  return {
    ...MOCK_CONTEXT_SNAPSHOT,
    repo: null,
    branch: null,
    snapshotStatus: "unavailable",
    contextStatus: { label: "Not configured", detail: null, severity: "warning" },
  };
}

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{`${location.pathname}${location.search}${location.hash}`}</div>;
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function renderPage(): Promise<{ container: HTMLElement; root: Root; rerender: () => Promise<void> }> {
  const { ContextPage } = await import("../context.js");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false }, mutations: { retry: false } },
  });
  // Re-render the same tree, e.g. after `authMock` switches the selected Team.
  const rerender = async () => {
    await act(async () => {
      root.render(
        <MemoryRouter>
          <QueryClientProvider client={queryClient}>
            <LocationProbe />
            <Routes>
              <Route path="/" element={<ContextPage />} />
              <Route path="/settings/account" element={<div>Account route</div>} />
            </Routes>
          </QueryClientProvider>
        </MemoryRouter>,
      );
    });
    await flush();
  };
  await rerender();
  return { container, root, rerender };
}

async function waitFor(check: () => boolean, label: string, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await flush();
  }
  throw new Error(`Timed out waiting for ${label}\n${document.body.textContent ?? ""}`);
}

const waitForText = (container: HTMLElement, text: string, timeoutMs?: number) =>
  waitFor(() => container.textContent?.includes(text) ?? false, `text: ${text}`, timeoutMs);

function buttonByText(container: ParentNode, text: string): HTMLButtonElement | null {
  return [...container.querySelectorAll("button")].find((button) => button.textContent?.trim() === text) ?? null;
}

async function click(element: Element | null): Promise<void> {
  if (!element) throw new Error("Expected element to click");
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
  await flush();
}

beforeEach(() => {
  document.body.innerHTML = "";
  window.sessionStorage.clear();
  panelMock.props = [];
  authMock.value = { organizationId: "org-1", role: "admin" };
  for (const mock of [
    contextApiMocks.getContextTreeSnapshot,
    contextApiMocks.initializeContextTree,
    githubAppMocks.getGithubAppInstallation,
    orgSettingsMocks.getGithubFeaturesSetting,
    agentApiMocks.getNewChatDefaultCandidates,
    resourceApiMocks.listTeamResourcesForOrg,
    meChatMocks.createMeTaskChat,
  ]) {
    mock.mockReset();
  }
  contextApiMocks.getContextTreeSnapshot.mockResolvedValue(unboundSnapshot());
  contextApiMocks.initializeContextTree.mockResolvedValue(TREE);
  githubAppMocks.getGithubAppInstallation.mockResolvedValue(installation());
  orgSettingsMocks.getGithubFeaturesSetting.mockResolvedValue({
    teamAgent: { agentUuid: "agent-team", agent: { uuid: "agent-team", name: "atlas", displayName: "Atlas" } },
  });
  agentApiMocks.getNewChatDefaultCandidates.mockResolvedValue({
    agent: { uuid: "agent-default", name: "rook", displayName: "Rook" },
  });
  resourceApiMocks.listTeamResourcesForOrg.mockResolvedValue([
    { type: "repo", status: "active", name: "acme/web" },
    { type: "repo", status: "active", name: "acme/api" },
    { type: "repo", status: "archived", name: "acme/old" },
    { type: "skill", status: "active", name: "lint-skill" },
  ]);
  meChatMocks.createMeTaskChat.mockResolvedValue({ chatId: "chat-seed-1" });
});

afterEach(() => {
  document.body.innerHTML = "";
  window.sessionStorage.clear();
});

describe("Context page — Create Context Tree", () => {
  it("hides the create button from members", async () => {
    authMock.value = { organizationId: "org-1", role: "member" };
    const { container, root } = await renderPage();
    await waitForText(container, "Ask an admin to set up your team's Context Tree.");
    expect(buttonByText(container, "Create Context Tree")).toBeNull();
    expect(githubAppMocks.getGithubAppInstallation).not.toHaveBeenCalled();
    await act(async () => root.unmount());
  });

  it("creates the tree, shows the repo link, and asks the Team Agent to write the first nodes", async () => {
    const { container, root } = await renderPage();
    await waitForText(container, "Create Context Tree");
    expect(githubAppMocks.getGithubAppInstallation).not.toHaveBeenCalled();

    await click(buttonByText(container, "Create Context Tree"));
    await waitForText(container, "Context Tree created");
    expect(contextApiMocks.initializeContextTree).toHaveBeenCalledTimes(1);
    expect(contextApiMocks.initializeContextTree).toHaveBeenCalledWith("org-1");
    const repoLink = container.querySelector(`a[href="${TREE.htmlUrl}"]`);
    expect(repoLink?.getAttribute("target")).toBe("_blank");

    await waitForText(container, "Atlas is reading your code repos");
    expect(container.textContent).toContain("It's this team's Team Agent.");
    expect(agentApiMocks.getNewChatDefaultCandidates).not.toHaveBeenCalled();
    expect(meChatMocks.createMeTaskChat).toHaveBeenCalledTimes(1);
    const body = meChatMocks.createMeTaskChat.mock.calls[0]?.[0];
    expect(body).toMatchObject({
      mode: "task",
      topic: "Write the first Context Tree nodes",
      initialRecipientAgentIds: ["agent-team"],
      initialMessage: { format: "text", source: "web" },
    });
    const content: string = body.initialMessage.content;
    expect(content).toContain(TREE.htmlUrl);
    expect(content).toContain("- acme/api\n- acme/web");
    expect(content).not.toContain("acme/old");
    expect(content).not.toContain("lint-skill");
    expect(content).toContain("context-tree-write");
    expect(content).toContain("Open a pull request");
    expect(window.sessionStorage.getItem("context:create-tree-intent")).toBeNull();

    await click(buttonByText(container, "Open the task"));
    expect(container.querySelector('[data-testid="location"]')?.textContent).toBe("/?c=chat-seed-1");
    await act(async () => root.unmount());
  });

  it("falls back to the admin's default Agent when no Team Agent is set", async () => {
    orgSettingsMocks.getGithubFeaturesSetting.mockResolvedValue({ teamAgent: { agentUuid: null, agent: null } });
    const { container, root } = await renderPage();
    await waitForText(container, "Create Context Tree");
    await click(buttonByText(container, "Create Context Tree"));
    await waitForText(container, "Rook is reading your code repos");
    expect(container.textContent).toContain("It's your default Agent");
    expect(agentApiMocks.getNewChatDefaultCandidates).toHaveBeenCalledWith({ cachedAgentId: null }, "org-1");
    expect(meChatMocks.createMeTaskChat.mock.calls[0]?.[0].initialRecipientAgentIds).toEqual(["agent-default"]);
    await act(async () => root.unmount());
  });

  it("keeps a create started for one Team on that Team when the admin switches Teams mid-flight", async () => {
    orgSettingsMocks.getGithubFeaturesSetting.mockResolvedValue({ teamAgent: { agentUuid: null, agent: null } });
    let finishInitialize: (tree: typeof TREE) => void = () => {};
    contextApiMocks.initializeContextTree.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishInitialize = resolve;
        }),
    );
    const { container, root, rerender } = await renderPage();
    await waitForText(container, "Create Context Tree");
    await click(buttonByText(container, "Create Context Tree"));
    await waitForText(container, "Creating Context Tree…");
    expect(contextApiMocks.initializeContextTree).toHaveBeenCalledWith("org-1");

    authMock.value = { organizationId: "org-2", role: "admin" };
    await rerender();
    await waitFor(() => buttonByText(container, "Create Context Tree") !== null, "org-2 idle create button");

    await act(async () => finishInitialize(TREE));
    await waitFor(() => meChatMocks.createMeTaskChat.mock.calls.length === 1, "first-content task for org-1");

    // Every follow-up request targets the Team the tree was created for.
    expect(orgSettingsMocks.getGithubFeaturesSetting).toHaveBeenCalledWith("org-1");
    expect(agentApiMocks.getNewChatDefaultCandidates).toHaveBeenCalledWith({ cachedAgentId: null }, "org-1");
    expect(resourceApiMocks.listTeamResourcesForOrg).toHaveBeenCalledWith("org-1");
    expect(meChatMocks.createMeTaskChat.mock.calls[0]?.[1]).toBe("org-1");
    expect(meChatMocks.createMeTaskChat.mock.calls[0]?.[0].initialRecipientAgentIds).toEqual(["agent-default"]);
    await flush();

    // org-2's page is untouched by org-1's results.
    expect(container.textContent).not.toContain("Context Tree created");
    expect(container.textContent).not.toContain("is reading your code repos");
    expect(buttonByText(container, "Create Context Tree")).not.toBeNull();
    expect(contextApiMocks.initializeContextTree).toHaveBeenCalledTimes(1);
    await act(async () => root.unmount());
  });

  it("explains when the Team has no Agent to write the first nodes", async () => {
    orgSettingsMocks.getGithubFeaturesSetting.mockResolvedValue({ teamAgent: { agentUuid: null, agent: null } });
    agentApiMocks.getNewChatDefaultCandidates.mockResolvedValue({ agent: null });
    const { container, root } = await renderPage();
    await waitForText(container, "Create Context Tree");
    await click(buttonByText(container, "Create Context Tree"));
    await waitForText(container, "No Agent is available to write the first nodes yet.");
    expect(container.querySelector(`a[href="${TREE.htmlUrl}"]`)).not.toBeNull();
    expect(meChatMocks.createMeTaskChat).not.toHaveBeenCalled();
    await act(async () => root.unmount());
  });

  it("keeps the created tree when the task dispatch fails and retries it", async () => {
    meChatMocks.createMeTaskChat.mockRejectedValueOnce(new ApiError(500, "boom"));
    const { container, root } = await renderPage();
    await waitForText(container, "Create Context Tree");
    await click(buttonByText(container, "Create Context Tree"));
    await waitForText(container, "Couldn't ask an Agent to write the first nodes: boom");
    expect(contextApiMocks.initializeContextTree).toHaveBeenCalledTimes(1);

    await click(buttonByText(container, "Try again"));
    await waitForText(container, "Atlas is reading your code repos");
    expect(contextApiMocks.initializeContextTree).toHaveBeenCalledTimes(1);
    expect(meChatMocks.createMeTaskChat).toHaveBeenCalledTimes(2);
    await act(async () => root.unmount());
  });

  it("offers the GitHub connect panel when no installation exists and resumes once it is connected", async () => {
    githubAppMocks.getGithubAppInstallation.mockResolvedValue(null);
    const { container, root } = await renderPage();
    await waitForText(container, "Create Context Tree");
    await click(buttonByText(container, "Create Context Tree"));

    await waitForText(container, "Connect GitHub first.");
    expect(container.querySelector('[data-testid="github-connect-panel"]')).not.toBeNull();
    expect(panelMock.props.at(-1)).toMatchObject({ initiallyOpen: true, fullRedirectNext: "/context" });
    expect(contextApiMocks.initializeContextTree).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem("context:create-tree-intent")).toContain("org-1");

    // The admin connects the installation in the panel; the 2s poll sees it.
    githubAppMocks.getGithubAppInstallation.mockResolvedValue(installation());
    await waitForText(container, "Context Tree created", 5000);
    expect(contextApiMocks.initializeContextTree).toHaveBeenCalledTimes(1);
    await act(async () => root.unmount());
  });

  it("links to GitHub for missing permissions and resumes once they are accepted", async () => {
    githubAppMocks.getGithubAppInstallation.mockResolvedValue(
      installation({ permissions: { administration: "write", contents: "write", workflows: "read" } }),
    );
    const { container, root } = await renderPage();
    await waitForText(container, "Create Context Tree");
    await click(buttonByText(container, "Create Context Tree"));

    await waitForText(container, "needs write access to Workflows");
    const link = container.querySelector('a[href="https://github.com/organizations/acme/settings/installations/42"]');
    expect(link?.textContent).toContain("Review permissions on GitHub");
    expect(contextApiMocks.initializeContextTree).not.toHaveBeenCalled();

    githubAppMocks.getGithubAppInstallation.mockResolvedValue(installation());
    await waitForText(container, "Context Tree created", 5000);
    await act(async () => root.unmount());
  });

  it("waits on a suspended installation", async () => {
    githubAppMocks.getGithubAppInstallation.mockResolvedValue(installation({ suspended: true }));
    const { container, root } = await renderPage();
    await waitForText(container, "Create Context Tree");
    await click(buttonByText(container, "Create Context Tree"));
    await waitForText(container, "installation is suspended");
    expect(contextApiMocks.initializeContextTree).not.toHaveBeenCalled();

    await click(buttonByText(container, "Cancel"));
    await waitForText(container, "Create Context Tree");
    expect(window.sessionStorage.getItem("context:create-tree-intent")).toBeNull();
    await act(async () => root.unmount());
  });

  it("resumes a create started before a GitHub redirect without another click", async () => {
    window.sessionStorage.setItem(
      "context:create-tree-intent",
      JSON.stringify({ organizationId: "org-1", startedAt: Date.now() }),
    );
    const { container, root } = await renderPage();
    await waitForText(container, "Context Tree created");
    expect(contextApiMocks.initializeContextTree).toHaveBeenCalledTimes(1);
    await act(async () => root.unmount());
  });

  it("does not resume another Team's create", async () => {
    window.sessionStorage.setItem(
      "context:create-tree-intent",
      JSON.stringify({ organizationId: "org-2", startedAt: Date.now() }),
    );
    const { container, root } = await renderPage();
    await waitForText(container, "Create Context Tree");
    expect(contextApiMocks.initializeContextTree).not.toHaveBeenCalled();
    await act(async () => root.unmount());
  });

  it("shows the initializer error and its next step", async () => {
    contextApiMocks.initializeContextTree.mockRejectedValueOnce(
      new ApiError(403, "token", undefined, "github_user_token_required"),
    );
    const { container, root } = await renderPage();
    await waitForText(container, "Create Context Tree");
    await click(buttonByText(container, "Create Context Tree"));
    await waitForText(container, "Reconnect GitHub in your account settings");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("personal account");
    expect(container.querySelector('a[href="/settings/account"]')).not.toBeNull();
    // A failure never auto-retries; the admin decides.
    expect(window.sessionStorage.getItem("context:create-tree-intent")).toBeNull();

    await click(buttonByText(container, "Try again"));
    await waitForText(container, "Context Tree created");
    expect(contextApiMocks.initializeContextTree).toHaveBeenCalledTimes(2);
    await act(async () => root.unmount());
  });

  it("asks for a reload when another admin bound a tree first", async () => {
    contextApiMocks.initializeContextTree.mockRejectedValueOnce(
      new ApiError(409, "Context Tree repo is already configured for this team"),
    );
    const { container, root } = await renderPage();
    await waitForText(container, "Create Context Tree");
    await click(buttonByText(container, "Create Context Tree"));
    await waitForText(container, "This team already has a Context Tree.");
    expect(buttonByText(container, "Reload")).not.toBeNull();
    expect(buttonByText(container, "Try again")).toBeNull();
    await act(async () => root.unmount());
  });
});
