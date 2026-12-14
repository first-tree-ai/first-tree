// @vitest-environment happy-dom

import type { ContextEnablementHandoff } from "@first-tree/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildByoSetupPrompt } from "../../lib/byo-setup-prompt.js";
import { COPY_FEEDBACK_MS } from "../../lib/use-copy-feedback.js";
import { ContextPersonalAccess, OnboardingContextPersonalAccess } from "../settings/context-enablement.js";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const activityMocks = vi.hoisted(() => ({ generateConnectToken: vi.fn() }));
const apiMocks = vi.hoisted(() => ({ getContextEnablementHandoff: vi.fn() }));
vi.mock("../../api/activity.js", () => activityMocks);
vi.mock("../../api/context-enablement.js", () => apiMocks);

describe("personal Context access", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn(async () => undefined) },
    });
    activityMocks.generateConnectToken.mockResolvedValue({
      bootstrapCommand: "'first-tree-staging' login 'short-lived-code'",
      installerUrl: "https://example.com/install.sh",
      binName: "first-tree-staging",
    });
    apiMocks.getContextEnablementHandoff.mockImplementation(
      async (_organizationId: string, provider: ContextEnablementHandoff["provider"], intent = "settings") => ({
        protocolVersion: 1,
        organizationId: "org-1",
        teamDisplayName: "Acme",
        role: "member",
        provider,
        intent,
        command: `'first-tree-staging' --json context enable --provider '${provider}' --team 'org-1' --plan`,
        workingDirectoryInstruction: "Run with an explicit project selector.",
      }),
    );
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.clearAllMocks();
  });

  async function render(ready: boolean) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <OnboardingContextPersonalAccess organizationId="org-1" ready={ready} />
        </QueryClientProvider>,
      );
      await Promise.resolve();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  function buttonByText(root: ParentNode, text: string): HTMLButtonElement | undefined {
    return [...root.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === text);
  }

  function promptPreview(): HTMLTextAreaElement | null {
    return document.body.querySelector<HTMLTextAreaElement>("[data-byo-setup-prompt-preview]");
  }

  async function clickAndFlush(button: HTMLButtonElement | undefined): Promise<void> {
    await act(async () => {
      button?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  it("offers an optional onboarding preview without gating on this browser's Computer", async () => {
    await render(true);
    expect(host.textContent).toContain("Use Team Context in your coding agent");
    expect(host.textContent).toContain("View setup prompt");
    expect(host.textContent).not.toContain("Copy setup prompt");
    expect(host.textContent).not.toContain("Preview prompt");
    expect(host.textContent).not.toContain("context enable --provider");
    expect(apiMocks.getContextEnablementHandoff).not.toHaveBeenCalled();

    await clickAndFlush(buttonByText(host, "View setup prompt"));

    expect(activityMocks.generateConnectToken).toHaveBeenCalledTimes(1);
    expect(apiMocks.getContextEnablementHandoff).toHaveBeenCalledWith("org-1", "claude-code", "onboarding");
    expect(apiMocks.getContextEnablementHandoff).toHaveBeenCalledWith("org-1", "codex", "onboarding");
    expect(apiMocks.getContextEnablementHandoff).toHaveBeenCalledWith("org-1", "opencode", "onboarding");
    expect(apiMocks.getContextEnablementHandoff).toHaveBeenCalledWith("org-1", "deepseek-harness", "onboarding");
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
    const preview = promptPreview();
    expect(preview?.value).toContain("'first-tree-staging' login 'short-lived-code'");
    expect(preview?.value).toContain("context enable --provider 'claude-code' --team 'org-1'");
    expect(preview?.value).toContain("context enable --provider 'codex' --team 'org-1'");
    expect(preview?.value).toContain("context enable --provider 'opencode' --team 'org-1'");
    expect(preview?.value).toContain("context enable --provider 'deepseek-harness' --team 'org-1'");
    expect(preview?.closest('[data-clarity-mask="true"]')).not.toBeNull();
    expect(document.body.textContent).toContain(
      "The coding agent will handle technical steps and ask only when needed.",
    );
    expect(document.body.textContent).toContain("Contains a temporary sign-in code. Don't share it.");

    await clickAndFlush(buttonByText(document.body, "Copy prompt"));
    const copiedPrompt = vi.mocked(navigator.clipboard.writeText).mock.calls[0]?.[0];
    expect(copiedPrompt).toContain("'first-tree-staging' login 'short-lived-code'");
    expect(copiedPrompt).toContain("context enable --provider 'claude-code' --team 'org-1'");
    expect(copiedPrompt).toContain("First Tree Web owns onboarding completion separately.");
    expect(copiedPrompt).not.toContain("onboarding completion has been recorded");
    expect(promptPreview()?.value).toContain("'first-tree-staging' login 'short-lived-code'");
    expect(document.body.textContent).toContain("Copied");
    expect(document.body.querySelector('span[aria-live="polite"]')?.textContent).toBe("Setup prompt copied.");
    expect(host.textContent).not.toContain("Copied — paste it into");
  });

  it("stays absent until Team Context prerequisites are ready", async () => {
    await render(false);
    expect(host.textContent).toBe("");
    expect(apiMocks.getContextEnablementHandoff).not.toHaveBeenCalled();
  });

  it("copies one provider-neutral onboarding prompt from the dialog without a provider picker", async () => {
    apiMocks.getContextEnablementHandoff.mockImplementation(
      async (_organizationId: string, provider: ContextEnablementHandoff["provider"]) => ({
        organizationId: "org-1",
        teamDisplayName: "Acme",
        role: "member",
        provider,
        command: `'first-tree-staging' --json context enable --provider '${provider}' --team 'org-1' --plan`,
        workingDirectoryInstruction: "Run this once from the repository root.",
      }),
    );
    await render(true);

    await clickAndFlush(buttonByText(host, "View setup prompt"));
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
    await clickAndFlush(buttonByText(document.body, "Copy prompt"));

    expect(apiMocks.getContextEnablementHandoff).toHaveBeenCalledTimes(4);
    const copiedPrompt = vi.mocked(navigator.clipboard.writeText).mock.calls[0]?.[0];
    expect(copiedPrompt).toContain("--provider 'codex'");
    expect(copiedPrompt).toContain("--provider 'claude-code'");
    expect(copiedPrompt).toContain("exact `applyCommand` from the plan envelope");
    expect(copiedPrompt).toContain("follow its `nextActions`");
    expect(copiedPrompt).toContain("current-session handoff uses schema version 3");
    expect(copiedPrompt).toContain("adopt its `activationContext`");
    expect(copiedPrompt).toContain("immutable activation receipt");
    expect(copiedPrompt).toContain("even if cwd changes later");
    expect(copiedPrompt).toContain("For every new Context task, run the loader again");
    expect(copiedPrompt).toContain("preserve its `firstTreeInvocation`");
    expect(copiedPrompt).toContain("`name` plus `skillDigest`");
    expect(copiedPrompt).toContain("full text is still directly available");
    expect(copiedPrompt).toContain("Do not run an independent hash check or persist a Core cache");
    expect(copiedPrompt).toContain("start a new Claude session");
    expect(copiedPrompt).toContain("carries no handoff is a normal terminal state");
    expect(copiedPrompt).toContain("Codex Hook trust");
    expect(copiedPrompt).toContain("at most twice");
    expect(copiedPrompt).toContain("Never show raw JSON");
    expect(copiedPrompt).not.toContain("--scope global|directory|session");
    expect(copiedPrompt).not.toContain("Exit and start a new Codex session");
    // The in-session reload/receipt adoption path was retired; the prompt must
    // never teach it back, because the CLI now only offers a new-session boundary.
    expect(copiedPrompt).not.toContain("/reload-plugins");
    expect(copiedPrompt).not.toContain("--reload-receipt");
  });

  it("does not copy an onboarding prompt after its readiness is revoked", async () => {
    let resolveHandoff:
      | ((handoff: Awaited<ReturnType<typeof apiMocks.getContextEnablementHandoff>>) => void)
      | undefined;
    apiMocks.getContextEnablementHandoff.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveHandoff = resolve;
        }),
    );
    await render(true);

    const viewPrompt = buttonByText(host, "View setup prompt");
    await act(async () => viewPrompt?.click());
    await render(false);
    await act(async () => {
      resolveHandoff?.({
        organizationId: "org-1",
        teamDisplayName: "Acme",
        role: "member",
        provider: "claude-code",
        command: "'first-tree-staging' --json context enable --provider 'claude-code' --team 'org-1' --plan",
        workingDirectoryInstruction: "Run this once from the repository root.",
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(host.textContent).toBe("");
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
  });

  it("surfaces an onboarding clipboard failure", async () => {
    vi.mocked(navigator.clipboard.writeText).mockRejectedValueOnce(new Error("clipboard denied"));
    vi.mocked(navigator.clipboard.writeText).mockResolvedValueOnce();
    await render(true);

    await clickAndFlush(buttonByText(host, "View setup prompt"));
    await clickAndFlush(buttonByText(document.body, "Copy prompt"));

    expect(document.body.textContent).toContain("Could not copy the setup prompt.");
    expect(promptPreview()).not.toBeNull();

    await clickAndFlush(buttonByText(document.body, "Copy prompt"));

    expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(2);
    expect(document.body.textContent).toContain("Copied");
    expect(document.body.textContent).not.toContain("Could not copy the setup prompt.");
    expect(promptPreview()).not.toBeNull();
  });

  it("lets the member close without copying or retaining the temporary prompt", async () => {
    await render(true);

    await clickAndFlush(buttonByText(host, "View setup prompt"));
    expect(promptPreview()).not.toBeNull();

    await clickAndFlush(buttonByText(document.body, "Close"));

    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
    expect(promptPreview()).toBeNull();
    expect(host.textContent).not.toContain("Copied —");
  });

  it("rejects a server handoff for a different Team", async () => {
    apiMocks.getContextEnablementHandoff.mockImplementation(
      async (_organizationId: string, provider: ContextEnablementHandoff["provider"]) => ({
        organizationId: provider === "codex" ? "org-other" : "org-1",
        teamDisplayName: "Acme",
        role: "member",
        provider,
        command: `'first-tree-staging' --json context enable --provider '${provider}' --team 'org-1' --plan`,
        workingDirectoryInstruction: "Run with an explicit project selector.",
      }),
    );
    await render(true);

    await clickAndFlush(buttonByText(host, "View setup prompt"));
    for (let attempt = 0; attempt < 5 && !host.textContent?.includes("Could not prepare"); attempt += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }

    expect(host.textContent).toContain("Could not prepare the setup prompt.");
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
  });

  it("copies one provider-neutral prompt containing all four exact server-authored commands", async () => {
    apiMocks.getContextEnablementHandoff.mockImplementation(
      async (_organizationId: string, provider: ContextEnablementHandoff["provider"]) => ({
        organizationId: "org-1",
        teamDisplayName: "Acme",
        role: "admin",
        provider,
        command: `'first-tree-staging' --json context enable --provider '${provider}' --team 'org-1' --plan`,
        workingDirectoryInstruction: "Run this once from the repository root.",
      }),
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <ContextPersonalAccess organizationId="org-1" />
        </QueryClientProvider>,
      );
      await Promise.resolve();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(host.textContent).toContain("Setup prompt");
    expect(host.textContent).toContain(
      "Open your project in Claude Code, Codex, OpenCode, or DeepSeek Harness, then paste this prompt into the conversation.",
    );
    expect(host.textContent).not.toContain("context enable --provider");
    await clickAndFlush(buttonByText(host, "View setup prompt"));
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
    expect(promptPreview()?.value).toContain("If you are Claude Code:");
    expect(promptPreview()?.value).toContain("If you are Codex:");
    expect(promptPreview()?.value).toContain("If you are OpenCode:");
    expect(promptPreview()?.value).toContain("If you are DeepSeek Harness:");

    await clickAndFlush(buttonByText(document.body, "Copy prompt"));

    const copiedPrompt = vi.mocked(navigator.clipboard.writeText).mock.calls[0]?.[0];
    expect(copiedPrompt).toContain("'first-tree-staging' login 'short-lived-code'");
    expect(copiedPrompt).toContain("If you are Claude Code:");
    expect(copiedPrompt).toContain("--provider 'claude-code' --team 'org-1'");
    expect(copiedPrompt).toContain("If you are Codex:");
    expect(copiedPrompt).toContain("--provider 'codex' --team 'org-1'");
    expect(copiedPrompt).toContain("If you are OpenCode:");
    expect(copiedPrompt).toContain("--provider 'opencode' --team 'org-1'");
    expect(copiedPrompt).toContain("If you are DeepSeek Harness:");
    expect(copiedPrompt).toContain("--provider 'deepseek-harness' --team 'org-1'");
    expect(copiedPrompt).toContain("never run a different provider's command");
    expect(copiedPrompt).toContain("Run only your own host's command, unchanged");
    expect(copiedPrompt).toContain("each available choice in plain language");
    expect(copiedPrompt).toContain("exact displayed directory");
    expect(copiedPrompt).toContain("--json context enable");
    expect(copiedPrompt).toContain("exact `applyCommand`");
    expect(copiedPrompt).toContain("First Tree CLI JSON envelopes");
    expect(copiedPrompt).toContain("current-session handoff uses schema version 3");
    expect(copiedPrompt).not.toContain("--scope global|directory|session");
    expect(copiedPrompt).not.toContain("Complete result with a missing or invalid handoff");
    expect(copiedPrompt).not.toContain("Determine whether this session has an attached local project");
    expect(copiedPrompt).toContain("Do not mark onboarding complete.");
    expect(promptPreview()).not.toBeNull();
    expect(document.body.textContent).toContain("Copied");
    expect(host.textContent).not.toContain("Copied — paste it into");
    expect(activityMocks.generateConnectToken).toHaveBeenCalledTimes(1);
    expect(apiMocks.getContextEnablementHandoff).toHaveBeenCalledTimes(4);
    expect(apiMocks.getContextEnablementHandoff).toHaveBeenCalledWith("org-1", "opencode");
  });

  it("rejects mismatched Team handoffs instead of copying an ambiguous prompt", () => {
    expect(() =>
      buildByoSetupPrompt({
        organizationId: "org-1",
        bootstrapCommand: "bootstrap-command",
        handoffs: [
          {
            protocolVersion: 1,
            organizationId: "org-1",
            teamDisplayName: "Acme",
            role: "admin",
            provider: "claude-code",
            intent: "settings",
            command: "claude-command",
            workingDirectoryInstruction: "Run from the repository root.",
          },
          {
            protocolVersion: 1,
            organizationId: "org-2",
            teamDisplayName: "Other",
            role: "admin",
            provider: "codex",
            intent: "settings",
            command: "codex-command",
            workingDirectoryInstruction: "Run from the repository root.",
          },
        ],
        intent: "settings",
      }),
    ).toThrow("expected Team");
  });

  it("builds a backward-compatible one-provider onboarding artifact", () => {
    const prompt = buildByoSetupPrompt({
      organizationId: "org-1",
      bootstrapCommand: "bootstrap-command",
      handoffs: [
        {
          protocolVersion: 1,
          organizationId: "org-1",
          teamDisplayName: "Acme",
          role: "member",
          provider: "claude-code",
          intent: "onboarding",
          command: "claude-command",
          workingDirectoryInstruction: "Run from the repository root.",
        },
      ],
      intent: "onboarding",
    });

    expect(prompt).toContain("bootstrap-command");
    expect(prompt).toContain("claude-command");
    expect(prompt).toContain("claude-command");
    expect(prompt).toContain("each available choice in plain language");
    expect(prompt).toContain("Do not choose for me");
    expect(prompt).not.toContain("Determine whether this session has an attached local project");
    expect(prompt).toContain("First Tree Web owns onboarding completion separately.");
    expect(prompt).not.toContain("confirms that onboarding is complete");
    expect(prompt).not.toContain("Do not mark onboarding complete.");
  });

  it("pins the current session to the verified provider/project receipt after cwd changes", () => {
    const prompt = buildByoSetupPrompt({
      organizationId: "org-1",
      bootstrapCommand: "bootstrap-command",
      handoffs: [
        {
          protocolVersion: 1,
          organizationId: "org-1",
          teamDisplayName: "Acme",
          role: "member",
          provider: "codex",
          intent: "onboarding",
          command: "codex-command",
          workingDirectoryInstruction: "Run unchanged.",
        },
      ],
      intent: "onboarding",
    });

    expect(prompt).toContain("current-session handoff uses schema version 3");
    expect(prompt).toContain("immutable activation receipt");
    expect(prompt).toContain("even if cwd changes later");
    expect(prompt).toContain("For every new Context task, run the loader again");
    expect(prompt).toContain("`policyDigest` for the Policy");
    expect(prompt).toContain("A matching path, Skill name, release version, or summary is not enough");
    expect(prompt).not.toContain("run the SCOPE router");
    expect(prompt).not.toContain("Never derive Team from cwd");
  });

  it("lets the Admin retry prompt preparation after an API failure", async () => {
    const preparePrompt = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce("ready-prompt");
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <ContextPersonalAccess organizationId="org-1" preparePrompt={preparePrompt} />
        </QueryClientProvider>,
      );
      await Promise.resolve();
    });
    await clickAndFlush(buttonByText(host, "View setup prompt"));

    expect(host.textContent).toContain("Could not prepare the setup prompt.");
    await clickAndFlush(buttonByText(host, "View setup prompt"));
    expect(promptPreview()?.value).toBe("ready-prompt");
    await clickAndFlush(buttonByText(document.body, "Copy prompt"));

    expect(promptPreview()?.value).toBe("ready-prompt");
    expect(document.body.textContent).toContain("Copied");
    expect(host.textContent).not.toContain("Copied — paste it into");
    expect(preparePrompt).toHaveBeenCalledTimes(2);
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith("ready-prompt");
  });

  it("keeps successful copy feedback transient and lets the member copy again", async () => {
    vi.useFakeTimers();
    try {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const preparePrompt = vi.fn().mockResolvedValue("ready-prompt");

      await act(async () => {
        root.render(
          <QueryClientProvider client={queryClient}>
            <ContextPersonalAccess organizationId="org-1" preparePrompt={preparePrompt} />
          </QueryClientProvider>,
        );
        await Promise.resolve();
      });

      const actions = host.querySelector<HTMLElement>("[data-byo-prompt-actions]");
      const actionChildCount = actions?.childElementCount;
      await act(async () => {
        buttonByText(host, "View setup prompt")?.click();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      await act(async () => {
        buttonByText(document.body, "Copy prompt")?.click();
        await Promise.resolve();
        await Promise.resolve();
      });

      const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
      expect(dialog?.querySelector("svg.lucide-check")).not.toBeNull();
      expect(dialog?.textContent).toContain("Copied");
      expect(promptPreview()?.value).toBe("ready-prompt");
      expect(actions?.childElementCount).toBe(actionChildCount);
      expect(dialog?.querySelector('span.sr-only[aria-live="polite"]')?.textContent).toBe("Setup prompt copied.");
      expect(actions?.querySelector('p[aria-live="polite"]')).toBeNull();
      expect(buttonByText(dialog ?? document.body, "Copied")?.getAttribute("aria-label")).toBe(
        "Copied. Copy prompt again",
      );

      let resolveRepeatedCopy: (() => void) | undefined;
      vi.mocked(navigator.clipboard.writeText).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveRepeatedCopy = resolve;
          }),
      );
      await act(async () => {
        buttonByText(dialog ?? document.body, "Copied")?.click();
        await Promise.resolve();
      });

      const copyingAgain = buttonByText(dialog ?? document.body, "Copying…");
      expect(copyingAgain?.getAttribute("aria-label")).toBeNull();
      expect(copyingAgain?.disabled).toBe(true);
      expect(dialog?.querySelector("svg.lucide-check")).toBeNull();
      expect(dialog?.querySelector("svg.lucide-clipboard")).not.toBeNull();

      await act(async () => {
        resolveRepeatedCopy?.();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(2);
      expect(navigator.clipboard.writeText).toHaveBeenLastCalledWith("ready-prompt");
      expect(promptPreview()?.value).toBe("ready-prompt");

      await act(async () => {
        await vi.advanceTimersByTimeAsync(COPY_FEEDBACK_MS);
      });

      expect(dialog?.querySelector("svg.lucide-check")).toBeNull();
      expect(host.querySelector("svg.lucide-eye")).not.toBeNull();
      expect(dialog?.textContent).toContain("Copy prompt");
      expect(dialog?.textContent).not.toContain("Copied");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a reopened prompt intact when an earlier clipboard write resolves late", async () => {
    let resolveCopy: (() => void) | undefined;
    vi.mocked(navigator.clipboard.writeText).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCopy = resolve;
        }),
    );
    const preparePrompt = vi.fn().mockResolvedValueOnce("first-prompt").mockResolvedValueOnce("second-prompt");
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <ContextPersonalAccess organizationId="org-1" preparePrompt={preparePrompt} />
        </QueryClientProvider>,
      );
      await Promise.resolve();
    });
    await clickAndFlush(buttonByText(host, "View setup prompt"));
    await clickAndFlush(buttonByText(document.body, "Copy prompt"));
    await clickAndFlush(buttonByText(document.body, "Close"));
    await clickAndFlush(buttonByText(host, "View setup prompt"));

    expect(promptPreview()?.value).toBe("second-prompt");
    await act(async () => {
      resolveCopy?.();
      await Promise.resolve();
    });

    expect(promptPreview()?.value).toBe("second-prompt");
    expect(host.textContent).not.toContain("Copied —");
  });

  it("does not copy a stale Team prompt after the Settings consumer switches Team", async () => {
    let resolveTeamA: ((prompt: string) => void) | undefined;
    const preparePrompt = vi.fn(
      (organizationId: string) =>
        new Promise<string>((resolve) => {
          if (organizationId === "org-a") resolveTeamA = resolve;
        }),
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <ContextPersonalAccess organizationId="org-a" preparePrompt={preparePrompt} />
        </QueryClientProvider>,
      );
    });
    await act(async () => buttonByText(host, "View setup prompt")?.click());

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <ContextPersonalAccess organizationId="org-b" preparePrompt={preparePrompt} />
        </QueryClientProvider>,
      );
    });
    await act(async () => {
      resolveTeamA?.("stale-org-a-prompt");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
    expect(host.textContent).toContain("View setup prompt");
    expect(promptPreview()).toBeNull();
  });

  it("does not copy a prompt after the Settings consumer unmounts", async () => {
    let resolvePrompt: ((prompt: string) => void) | undefined;
    const preparePrompt = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolvePrompt = resolve;
        }),
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <ContextPersonalAccess organizationId="org-a" preparePrompt={preparePrompt} />
        </QueryClientProvider>,
      );
    });
    await act(async () => buttonByText(host, "View setup prompt")?.click());
    await act(async () => root.render(null));
    await act(async () => {
      resolvePrompt?.("unmounted-prompt");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
  });
});
