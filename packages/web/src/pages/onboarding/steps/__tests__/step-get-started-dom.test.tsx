// @vitest-environment happy-dom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OnboardingFlowValue } from "../../onboarding-flow.js";
import { OnboardingFlowContext } from "../../onboarding-flow.js";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  listAgents: vi.fn(),
  listMembers: vi.fn(),
  startOnboardingChat: vi.fn(),
}));
vi.mock("../../../../api/agents.js", () => ({ listAgents: mocks.listAgents }));
vi.mock("../../../../api/members.js", () => ({ listMembers: mocks.listMembers }));
vi.mock("../../start-chat.js", () => ({ startOnboardingChat: mocks.startOnboardingChat }));

// Imported after the mocks are registered.
import { StepGetStarted } from "../step-get-started.js";

const roots: Root[] = [];
let queryClient: QueryClient;

function flow(overrides: Partial<OnboardingFlowValue> = {}): OnboardingFlowValue {
  return {
    path: "invitee",
    sequence: ["get-started", "connect-computer", "create-agent", "start-chat"],
    activeIndex: 0,
    activeStep: "get-started",
    goNext: vi.fn(),
    goTo: vi.fn(),
    reportStepFailure: vi.fn(),
    organizationId: "org-1",
    memberId: "member-me",
    role: "member",
    username: "casey",
    teamDisplayName: "Acme",
    orgHasOtherMembers: true,
    computer: {
      connectedClients: [],
      selectedClientId: null,
      setSelectedClientId: vi.fn(),
      connectedClient: null,
      capabilitiesLoaded: false,
      okRuntimes: [],
      selectedRuntime: null,
      setSelectedRuntime: vi.fn(),
      cliCommand: "first-tree login connect-token",
      tokenError: null,
      retry: vi.fn(),
    },
    agentDisplayName: "Assistant",
    setAgentDisplayName: vi.fn(),
    visibility: "organization",
    setVisibility: vi.fn(),
    agentPhase: "idle",
    agentError: null,
    createAgent: vi.fn(),
    retryAgent: vi.fn(),
    createdAgentUuid: null,
    hasAgent: false,
    offerTeamAgentStart: true,
    selectedRepoUrls: [],
    setSelectedRepoUrls: vi.fn(),
    hasRepoDraft: false,
    treeBindingPlan: "createBinding",
    setTreeBindingPlan: vi.fn(),
    treeUrl: "",
    setTreeUrl: vi.fn(),
    treeAutoDetectDone: false,
    markTreeAutoDetectDone: vi.fn(),
    completeAndEnterChat: vi.fn(async () => undefined),
    finishLater: vi.fn(async () => undefined),
    ...overrides,
  };
}

function teammateAgent(uuid: string, displayName: string, managerId: string) {
  return {
    uuid,
    name: displayName.toLowerCase().replace(/\s+/g, "-"),
    displayName,
    type: "agent",
    managerId,
    avatarImageUrl: null,
    avatarColorToken: null,
  };
}

async function renderStep(value: OnboardingFlowValue): Promise<HTMLElement> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  const inner: ReactElement = (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <OnboardingFlowContext.Provider value={value}>
          <StepGetStarted />
        </OnboardingFlowContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>
  );
  await act(async () => {
    root.render(inner);
    await Promise.resolve();
  });
  return container;
}

function click(el: Element | null | undefined): Promise<void> {
  return act(async () => {
    (el as HTMLElement | null)?.click();
    await Promise.resolve();
  });
}

/** Let React Query settle an async queryFn (macrotask + microtask). */
function flushQueries(): Promise<void> {
  return act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function buttonByText(container: HTMLElement, text: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.includes(text));
}

async function openContinueWithout(container: HTMLElement): Promise<void> {
  await click(buttonByText(container, "Continue without my own agent"));
  await flushQueries();
}

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
  });
  mocks.listAgents.mockReset().mockResolvedValue({
    items: [teammateAgent("agent-1", "Dev Assistant", "member-owner")],
    nextCursor: null,
  });
  mocks.listMembers
    .mockReset()
    .mockResolvedValue([{ id: "member-owner", displayName: "Zhang Wei", username: "zhangwei" }]);
  mocks.startOnboardingChat.mockReset().mockResolvedValue("chat-quick-start");
});

afterEach(() => {
  for (const root of roots.splice(0)) {
    act(() => root.unmount());
  }
  document.body.innerHTML = "";
});

describe("StepGetStarted", () => {
  it("shows one personal-agent recommendation before revealing alternatives", async () => {
    const value = flow({ offerTeamAgentStart: false });
    const container = await renderStep(value);
    expect(container.textContent).toContain("You've joined Acme");
    expect(container.textContent).toContain("Set up your First Tree agent");
    expect(container.textContent).toContain("Connect computer");
    expect(container.textContent).toContain("Meet your agent");
    expect(container.textContent).not.toContain("Pick a team agent");
    expect(container.textContent).not.toContain("Use the Context Tree in Claude Code, Codex, or OpenCode");
    expect(mocks.listAgents).not.toHaveBeenCalled();
    await click(buttonByText(container, "Set up my agent"));
    expect(value.goNext).toHaveBeenCalledTimes(1);
  });

  it("skips the computer step when a supported coding tool is already ready", async () => {
    const value = flow({
      computer: {
        connectedClients: [],
        selectedClientId: "client-1",
        setSelectedClientId: vi.fn(),
        connectedClient: {
          id: "client-1",
          hostname: "caseys-mac",
        } as OnboardingFlowValue["computer"]["connectedClient"],
        capabilitiesLoaded: true,
        okRuntimes: ["claude-code"],
        selectedRuntime: "claude-code",
        setSelectedRuntime: vi.fn(),
        cliCommand: "",
        tokenError: null,
        retry: vi.fn(),
      },
    });
    const container = await renderStep(value);
    await flushQueries();
    expect(container.textContent).toContain("Your computer is connected");
    await click(buttonByText(container, "Create my agent"));
    expect(value.goTo).toHaveBeenCalledWith(2);
    expect(value.goNext).not.toHaveBeenCalled();
  });

  it("a failed roster read shows an error with retry, not a false empty state", async () => {
    mocks.listAgents.mockRejectedValueOnce(new Error("boom"));
    const value = flow();
    const container = await renderStep(value);
    await openContinueWithout(container);
    expect(container.textContent).toContain("Couldn't load your team's agents");
    expect(container.textContent).not.toContain("No team agent is available");
    // Retry refetches and renders the roster.
    await click(buttonByText(container, "Try again"));
    await flushQueries();
    expect(container.textContent).toContain("Dev Assistant");
  });

  it("does not expose a Team-agent start when owner disclosure cannot load", async () => {
    mocks.listMembers.mockRejectedValueOnce(new Error("boom"));
    const value = flow();
    const container = await renderStep(value);
    await openContinueWithout(container);

    expect(container.textContent).toContain("Couldn't load your team's agents");
    expect(container.textContent).not.toContain("Uses its owner's connected computer");
    expect(buttonByText(container, "Start chat")).toBeUndefined();
  });

  it("reveals Team-agent start only after explicit continuation", async () => {
    const value = flow();
    const container = await renderStep(value);
    expect(container.textContent).not.toContain("Pick a team agent");
    expect(container.textContent).not.toContain("Use the Context Tree in Claude Code, Codex, or OpenCode");
    await openContinueWithout(container);
    expect(container.textContent).toContain("Pick a team agent");
    expect(container.textContent).toContain("Dev Assistant");
  });

  it("Team-agent quick start stays resumable without requiring a personal Computer", async () => {
    const value = flow();
    const container = await renderStep(value);
    await openContinueWithout(container);
    expect(container.textContent).toContain("Pick a team agent");
    expect(container.textContent).toContain("Dev Assistant");
    expect(container.textContent).toContain("Run by Zhang Wei");
    expect(container.textContent).toContain("Uses Zhang Wei's connected computer and coding plan");
    const ownerDisclosure = Array.from(container.querySelectorAll(".text-caption")).find((element) =>
      element.textContent?.includes("Uses Zhang Wei's connected computer"),
    );
    expect(ownerDisclosure?.classList.contains("truncate")).toBe(false);
    expect(ownerDisclosure?.classList.contains("break-words")).toBe(true);
    // The picker asks the server for non-human agents only, so human mirrors
    // can never crowd eligible agents off a page.
    expect(mocks.listAgents).toHaveBeenCalledWith(expect.objectContaining({ type: "agent", addressableOnly: true }));
    await click(buttonByText(container, "Start chat"));
    expect(mocks.startOnboardingChat).toHaveBeenCalledTimes(1);
    const args = mocks.startOnboardingChat.mock.calls[0]?.[0];
    expect(args.agent.uuid).toBe("agent-1");
    expect(args.stamp).toBe("invitee_skip");
    expect(args.bootstrap).toContain("chose to start with a Team agent");
    expect(value.completeAndEnterChat).toHaveBeenCalledWith("chat-quick-start", "get-started", "invitee_skip");
  });

  it("pages through every roster page so a later-page agent still shows", async () => {
    mocks.listAgents
      .mockResolvedValueOnce({
        items: [teammateAgent("agent-1", "Dev Assistant", "member-owner")],
        nextCursor: "2026-01-01T00:00:00.000Z",
      })
      .mockResolvedValueOnce({
        items: [teammateAgent("agent-2", "Docs Helper", "member-owner")],
        nextCursor: null,
      });
    const value = flow();
    const container = await renderStep(value);
    await openContinueWithout(container);
    expect(mocks.listAgents).toHaveBeenCalledTimes(2);
    expect(mocks.listAgents.mock.calls[1]?.[0]).toMatchObject({ cursor: "2026-01-01T00:00:00.000Z" });
    expect(container.textContent).toContain("Dev Assistant");
    expect(container.textContent).toContain("Docs Helper");
  });

  it("excludes the member's own agents from the picker", async () => {
    mocks.listAgents.mockResolvedValue({
      items: [
        teammateAgent("mine-1", "My Agent", "member-me"),
        teammateAgent("agent-1", "Dev Assistant", "member-owner"),
      ],
      nextCursor: null,
    });
    const value = flow();
    const container = await renderStep(value);
    await openContinueWithout(container);
    expect(container.textContent).toContain("Dev Assistant");
    expect(container.textContent).not.toContain("My Agent");
    expect(Array.from(container.querySelectorAll("button")).filter((b) => b.textContent === "Start chat")).toHaveLength(
      1,
    );
  });

  it("empty picker returns to the recommended path", async () => {
    mocks.listAgents.mockResolvedValue({ items: [], nextCursor: null });
    const value = flow();
    const container = await renderStep(value);
    await openContinueWithout(container);
    expect(container.textContent).toContain("No Team agent is available right now");
    await click(buttonByText(container, "Back"));
    expect(container.textContent).toContain("Set up your First Tree agent");
    expect(value.goNext).not.toHaveBeenCalled();
  });
});
