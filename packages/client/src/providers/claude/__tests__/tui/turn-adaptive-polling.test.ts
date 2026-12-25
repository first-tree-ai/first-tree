import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockCtxPlumbing } from "../../../../__tests__/test-helpers.js";
import type { ChatContext } from "../../../../runtime/chat-context.js";
import type { SessionContext, SessionMessage } from "../../../../runtime/handler.js";
import { deliveryTokenFromSessionContext } from "../../../../runtime/handler.js";

const state = vi.hoisted(() => ({
  workspaceRoot: "",
  paneScript: [] as string[],
  captureTimes: [] as number[],
  chatContext: {
    chatId: "chat-tui-adaptive-polling",
    title: "adaptive polling",
    topic: null,
    description: null,
    participants: [],
  } satisfies ChatContext,
}));

vi.mock("../../../../runtime/agent-bootstrap.js", () => ({
  ensureAgentBootstrap: vi.fn(
    (args: {
      workspace: string;
      agentName: string;
      contextTreePath: string | null;
      contextSourceKind: string;
      briefing: string;
      sessionCtx: { agent: SessionContext["agent"]; sdk: { serverUrl: string } };
    }) => {
      const runtimeDir = join(args.workspace, ".first-tree-workspace");
      mkdirSync(runtimeDir, { recursive: true });
      writeFileSync(
        join(runtimeDir, "identity.json"),
        JSON.stringify({
          agentId: args.sessionCtx.agent.agentId,
          agentName: args.agentName,
          displayName: args.sessionCtx.agent.displayName,
          type: args.sessionCtx.agent.type,
          visibility: args.sessionCtx.agent.visibility,
          delegateMention: args.sessionCtx.agent.delegateMention,
          metadata: args.sessionCtx.agent.metadata,
          serverUrl: args.sessionCtx.sdk.serverUrl,
          contextSourceKind: args.contextSourceKind,
          contextTreePath: args.contextTreePath,
        }),
      );
      writeFileSync(join(args.workspace, "AGENTS.md"), args.briefing);
      const claudePath = join(args.workspace, "CLAUDE.md");
      rmSync(claudePath, { force: true });
      if (process.platform === "win32") writeFileSync(claudePath, args.briefing);
      else symlinkSync("AGENTS.md", claudePath);
    },
  ),
}));

vi.mock("../../../../runtime/agent-briefing.js", () => ({
  buildAgentBriefing: vi.fn(() => "briefing"),
}));

vi.mock("../../../../runtime/chat-context.js", () => ({
  fetchChatContext: vi.fn(async () => state.chatContext),
}));

vi.mock("../../../../runtime/context-tree-git-status.js", () => ({
  createContextTreeGitWriteTracker: vi.fn(() => ({})),
}));

vi.mock("../../../../runtime/source-repos.js", () => ({
  currentSourceRepoNamesFromPayload: vi.fn(() => null),
  declaredSourceRepos: vi.fn(() => []),
}));

vi.mock("../../../../runtime/workspace.js", () => ({
  acquireAgentHome: vi.fn(() => state.workspaceRoot),
  markWorkspaceInitComplete: vi.fn((workspace: string) => {
    const runtimeDir = join(workspace, ".first-tree-workspace");
    mkdirSync(runtimeDir, { recursive: true });
    writeFileSync(join(runtimeDir, "init-complete"), JSON.stringify({ schemaVersion: 1, completedAt: "now" }));
  }),
}));

vi.mock("../../tool-call-processor.js", () => ({
  createToolCallProcessor: vi.fn(() => ({
    flush: vi.fn(),
    onMessage: vi.fn(),
  })),
}));

vi.mock("../../mcp-config.js", () => ({
  mapMcpServers: vi.fn(() => []),
}));

vi.mock("../../executable.js", () => ({
  resolveClaudeCodeExecutable: vi.fn(() => ({ path: "/bin/claude-fake" })),
}));

vi.mock("../../tui/tmux-session.js", () => ({
  capturePane: vi.fn(async () => {
    const index = state.captureTimes.length;
    state.captureTimes.push(Date.now());
    const phase = state.paneScript[Math.min(index, state.paneScript.length - 1)] ?? "done";
    if (phase === "working") return "esc to interrupt\n❯ ready";
    if (phase === "streaming") return "esc to interrupt\n⏺ streaming output\n❯ ready";
    return "bypass permissions on\n❯ ready";
  }),
  deriveSessionName: vi.fn(() => "ftth-test-session"),
  killSession: vi.fn(async () => undefined),
  listOwnedSessions: vi.fn(async () => []),
  newSession: vi.fn(async () => undefined),
  ownedSessionPrefix: vi.fn(() => "ftth-test-"),
  pasteText: vi.fn(async () => undefined),
  sendKey: vi.fn(async () => undefined),
  sessionExists: vi.fn(async () => false),
  waitForReady: vi.fn(async () => undefined),
}));

vi.mock("../../tui/transcript-tail.js", () => ({
  transcriptPathFor: vi.fn(() => "/tmp/fake-transcript.jsonl"),
  TranscriptTailer: class {
    drainEntries() {
      return [];
    }
  },
}));

import { createClaudeCodeTuiHandler } from "../../tui/index.js";

const AGENT_ID = "019eca71-0000-7000-8000-000000000001";
const CHAT_ID = "chat-tui-adaptive-polling";

function makeMessage(id: string, content: string): SessionMessage {
  return {
    id,
    chatId: CHAT_ID,
    senderId: "sender-1",
    format: "text",
    content,
    metadata: {},
    inboxEntryId: 1,
  };
}

function makeContext(): SessionContext {
  const sendMessage = vi.fn().mockResolvedValue(undefined);
  const plumbing = mockCtxPlumbing({ sendMessage }, CHAT_ID);
  return {
    agent: {
      agentId: AGENT_ID,
      inboxId: `inbox_${AGENT_ID}`,
      displayName: "tui-agent",
      type: "agent",
      visibility: "organization",
      delegateMention: null,
      metadata: {},
    },
    sdk: { serverUrl: "http://test", sendMessage } as unknown as SessionContext["sdk"],
    chatId: CHAT_ID,
    log: () => {},
    recordProviderActivity: () => {},
    noteTurnStart: () => {},
    emitEvent: () => {},
    ...plumbing,
    finishTurn: vi.fn(plumbing.finishTurn),
    retryTurn: vi.fn(plumbing.retryTurn),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  state.workspaceRoot = mkdtempSync(join(tmpdir(), "ft-tui-adaptive-poll-"));
  state.paneScript = [];
  state.captureTimes.length = 0;
});

afterEach(() => {
  rmSync(state.workspaceRoot, { recursive: true, force: true });
});

describe("claude-code-tui adaptive turn polling (PERF-043)", () => {
  it("backs off while the pane is unchanged and still reacts promptly to a change", { timeout: 15_000 }, async () => {
    const handler = createClaudeCodeTuiHandler({
      runtimeProvider: "claude-code-tui",
      workspaceRoot: state.workspaceRoot,
      agentName: "test-agent",
      clientId: "client-test",
    });
    const ctx = makeContext();
    const turn = handler.start(makeMessage("m1", "hi"), ctx, deliveryTokenFromSessionContext(ctx));
    // Scripted pane phases: two unchanged working polls, one streaming poll
    // (pane content changes -> cadence resets), then the turn settles.
    state.paneScript = ["working", "working", "streaming", "done"];
    await turn;
    await handler.shutdown();

    expect(state.captureTimes.length).toBe(4);
    const gaps: number[] = [];
    for (let index = 1; index < state.captureTimes.length; index += 1) {
      const previous = state.captureTimes[index - 1];
      const current = state.captureTimes[index];
      if (previous === undefined || current === undefined) continue;
      gaps.push(current - previous);
    }
    const [gap1, gap2, gap3] = gaps;
    expect(gap1).toBeGreaterThanOrEqual(200);
    expect(gap1).toBeLessThan(470);
    expect(gap2).toBeGreaterThanOrEqual(470);
    expect(gap2).toBeLessThan(1000);
    expect(gap3).toBeGreaterThanOrEqual(200);
    expect(gap3).toBeLessThan(470);
    expect(ctx.finishTurn).toHaveBeenCalledTimes(1);
  });
});
