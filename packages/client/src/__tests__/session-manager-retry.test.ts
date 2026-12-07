import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type InboxEntryWithMessage,
  parseProviderRetryEventMessage,
  type SessionEvent,
  type SessionState,
} from "@first-tree/shared";
import { describe, expect, it, vi } from "vitest";
import { type FirstTreeHubSDK, SdkError } from "../cloud/sdk.js";
import { CodexAppServerStartupError } from "../providers/codex/app-server/index.js";
import {
  CodexBinaryVerifyTransientError,
  createCodexAutomaticResolutionFailureTracker,
  createCodexClientWithBinaryFallback,
} from "../providers/codex/binary.js";
import type { ContextSource } from "../runtime/context-source.js";
import type {
  AgentHandler,
  HandlerConfig,
  HandlerFactory,
  SessionContext,
  SessionMessage,
} from "../runtime/handler.js";
import { ManagedSkillsUnsafeDiscoveryError } from "../runtime/managed-skills.js";
import { SessionRuntime } from "../runtime/session-runtime.js";
import { silentLogger } from "./_logger-helpers.js";
import { mockEntry } from "./test-helpers.js";

/**
 * Bug 1 fix (client-resilience-design §5.1): a transient-classified failure
 * during handler.start / handler.resume keeps the SessionEntry around with a
 * scheduled retry rather than deleting it. Permanent failures still go
 * through the legacy F2 teardown path.
 */

function mockSdk(): { sdk: FirstTreeHubSDK; sendMessage: ReturnType<typeof vi.fn> } {
  const sendMessage = vi.fn().mockResolvedValue({ id: "msg-reply" });
  const listChatParticipants = vi.fn().mockResolvedValue([]);
  return {
    sdk: {
      register: vi.fn(),
      sendMessage,
      sendToAgent: vi.fn().mockResolvedValue({ id: "msg-dm" }),
      listChatParticipants,
    } as unknown as FirstTreeHubSDK,
    sendMessage,
  };
}

function makeRuntime(opts: {
  handlers: AgentHandler[];
  sdk?: FirstTreeHubSDK;
  ackEntry?: (entryId: number) => Promise<void>;
  recoverChat?: (chatId: string) => Promise<void>;
  onStateChange?: (chatId: string, state: SessionState) => void;
  onSessionEvent?: (chatId: string, event: SessionEvent) => void;
  handlerConfig?: HandlerConfig;
  resolveContextSource?: () => Promise<ContextSource>;
}): SessionRuntime {
  const factory: HandlerFactory = () => {
    const next = opts.handlers.shift();
    if (!next) throw new Error("handler factory exhausted");
    return next;
  };
  return new SessionRuntime({
    session: { idle_timeout: 300, max_sessions: 10, working_grace_seconds: 3600, reconcile_interval_seconds: 300 },
    concurrency: 5,
    handlerFactory: factory,
    handlerConfig: opts.handlerConfig ?? { workspaceRoot: "/tmp/test-retry", runtimeProvider: "codex" },
    resolveContextSource: opts.resolveContextSource,
    agentIdentity: {
      agentId: "agent-1",
      inboxId: "inbox-agent-1",
      displayName: "Test Agent",
      type: "agent",
      visibility: "organization",
      delegateMention: null,
      metadata: {},
    },
    sdk: opts.sdk ?? mockSdk().sdk,
    log: silentLogger(),
    ackEntry: opts.ackEntry ?? vi.fn<(entryId: number) => Promise<void>>().mockResolvedValue(undefined),
    recoverChat: opts.recoverChat,
    onStateChange: opts.onStateChange,
    onSessionEvent: opts.onSessionEvent,
  });
}

class FakeRateLimit extends Error {
  override name = "RateLimitError";
  status = 429;
}

describe("SessionRuntime: transient session retry", () => {
  it("keeps the entry alive and schedules a retry on RateLimitError", async () => {
    const handler: AgentHandler = {
      start: vi.fn().mockRejectedValue(new FakeRateLimit("rate limited")),
      resume: vi.fn().mockResolvedValue({
        sessionId: "session-after-retry",
        route: { kind: "owned" as const, mode: "queued" as const },
      }),
      inject: vi.fn(),
      suspend: vi.fn().mockResolvedValue(undefined),
      shutdown: vi.fn().mockResolvedValue(undefined),
    };
    const stateChanges: SessionState[] = [];
    const sm = makeRuntime({
      handlers: [handler],
      onStateChange: (_chat, state) => stateChanges.push(state),
    });

    await sm.dispatch(mockEntry({ id: 1, chatId: "chat-rate" }));

    // First report is `active` (pre-start); retry path does NOT emit `errored`
    // because we did not classify this as permanent.
    expect(stateChanges).toEqual(["active"]);

    // No "Session start failed" event was forwarded as a structured error to
    // the chat — transient retries stay silent so the user does not see
    // intermediate failures.
    // SessionRuntime state should still hold the entry so a user message can
    // trigger an immediate retry.
    expect(sm.totalCount).toBe(1);

    await sm.shutdown();
  });

  it("bounds identical Codex candidate launch failures and stops scheduling provider retries", async () => {
    vi.useFakeTimers();
    try {
      const tracker = createCodexAutomaticResolutionFailureTracker();
      const candidate = "/Users/test/.npm-global/bin/codex";
      const boundedHandler = (): AgentHandler => ({
        start: vi.fn(async () => {
          createCodexClientWithBinaryFallback(
            { env: { FIRST_TREE_CHAT_ID: "chat-codex-bounded" } },
            () => {
              throw new Error("Unable to locate Codex CLI binaries");
            },
            {
              resolveCandidates: () => [candidate],
              verifyPath: () => ({
                ok: false,
                transient: true,
                reason: "`codex --version` killed by SIGKILL",
              }),
              failureTracker: tracker,
            },
          );
          throw new Error("unreachable");
        }),
        resume: vi.fn(),
        inject: vi.fn(),
        suspend: vi.fn().mockResolvedValue(undefined),
        shutdown: vi.fn().mockResolvedValue(undefined),
      });
      const events: SessionEvent[] = [];
      const sm = makeRuntime({
        handlers: [boundedHandler(), boundedHandler(), boundedHandler()],
        onSessionEvent: (_chatId, event) => events.push(event),
      });

      await sm.dispatch(mockEntry({ id: 1, chatId: "chat-codex-bounded" }));
      await vi.advanceTimersByTimeAsync(1_000);
      await vi.advanceTimersByTimeAsync(2_000);

      const retryEvents = events
        .filter((event): event is Extract<SessionEvent, { kind: "error" }> => event.kind === "error")
        .map((event) => parseProviderRetryEventMessage(event.payload.message))
        .filter((event) => event !== null);
      expect(retryEvents.filter((event) => event.event === "provider_retry_scheduled")).toHaveLength(2);
      expect(retryEvents).toContainEqual(
        expect.objectContaining({
          event: "provider_failure_terminal",
          category: "capability",
          reasonCode: "codex_binary_unusable",
          scope: "session_start",
        }),
      );
      expect(retryEvents.some((event) => event.event === "provider_retry_exhausted")).toBe(false);
      expect(sm.totalCount).toBe(0);

      const eventCount = events.length;
      await vi.advanceTimersByTimeAsync(120_000);
      expect(events).toHaveLength(eventCount);
      await sm.shutdown();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps non-identical forced app-server binary smoke failures on the Codex transient schedule", async () => {
    vi.useFakeTimers();
    try {
      const transientAppServerHandler = (detail: string): AgentHandler => ({
        start: vi
          .fn()
          .mockRejectedValue(
            new CodexAppServerStartupError("resolve-binary", new CodexBinaryVerifyTransientError(detail)),
          ),
        resume: vi.fn(),
        inject: vi.fn(),
        suspend: vi.fn().mockResolvedValue(undefined),
        shutdown: vi.fn().mockResolvedValue(undefined),
      });
      const events: SessionEvent[] = [];
      const sm = makeRuntime({
        handlers: [
          transientAppServerHandler("candidate A timed out"),
          transientAppServerHandler("candidate A was killed by SIGKILL"),
          transientAppServerHandler("candidate B timed out"),
          transientAppServerHandler("candidate B was killed by SIGTERM"),
        ],
        onSessionEvent: (_chatId, event) => events.push(event),
      });

      await sm.dispatch(mockEntry({ id: 1, chatId: "chat-app-server-varying-transient" }));
      await vi.advanceTimersByTimeAsync(1_000);
      await vi.advanceTimersByTimeAsync(2_000);
      await vi.advanceTimersByTimeAsync(4_000);

      const retryEvents = events
        .filter((event): event is Extract<SessionEvent, { kind: "error" }> => event.kind === "error")
        .map((event) => parseProviderRetryEventMessage(event.payload.message))
        .filter((event) => event !== null);
      const scheduled = retryEvents.filter((event) => event.event === "provider_retry_scheduled");
      expect(scheduled).toHaveLength(4);
      expect(scheduled.every((event) => event.category === "transient_transport")).toBe(true);
      expect(scheduled.every((event) => event.reasonCode === "codex_verify_transient")).toBe(true);
      expect(scheduled.at(-1)).toMatchObject({ attempt: 4, retryMode: "background" });
      expect(retryEvents.some((event) => event.event === "provider_retry_exhausted")).toBe(false);
      expect(retryEvents.some((event) => event.event === "provider_failure_terminal")).toBe(false);
      expect(sm.totalCount).toBe(1);

      await sm.shutdown();
    } finally {
      vi.useRealTimers();
    }
  });

  it("permanent error still removes the entry (legacy F2 path)", async () => {
    class FakeAuthRejected extends Error {
      override name = "ClientUserMismatchError";
    }
    const handler: AgentHandler = {
      start: vi.fn().mockRejectedValue(new FakeAuthRejected("nope")),
      resume: vi.fn(),
      inject: vi.fn(),
      suspend: vi.fn().mockResolvedValue(undefined),
      shutdown: vi.fn().mockResolvedValue(undefined),
    };
    const events: SessionEvent[] = [];
    const stateChanges: SessionState[] = [];
    const sm = makeRuntime({
      handlers: [handler],
      onStateChange: (_chat, state) => stateChanges.push(state),
      onSessionEvent: (_chat, ev) => events.push(ev),
    });

    await sm.dispatch(mockEntry({ id: 1, chatId: "chat-perm" }));

    expect(stateChanges).toEqual(["active", "errored"]);
    expect(sm.totalCount).toBe(0);
    expect(events.some((e) => e.kind === "error")).toBe(true);

    await sm.shutdown();
  });

  it("retry_scheduled event payload carries the raw err.message for operator diagnosis", async () => {
    // Surfacing the underlying err.message into the resilience event payload
    // is the only way the web UI (or an operator tailing the log) can see the
    // actual cause for a `reasonCode:"unknown"` / `git_unknown` transient. The
    // reasonCode alone is not actionable on those buckets — see the prod
    // incident motivating the git-error classification PR.
    const handler: AgentHandler = {
      start: vi.fn().mockRejectedValue(new FakeRateLimit("upstream rate limited — please retry shortly")),
      resume: vi.fn(),
      inject: vi.fn(),
      suspend: vi.fn().mockResolvedValue(undefined),
      shutdown: vi.fn().mockResolvedValue(undefined),
    };
    const events: SessionEvent[] = [];
    const sm = makeRuntime({
      handlers: [handler],
      onSessionEvent: (_chat, ev) => events.push(ev),
    });

    await sm.dispatch(mockEntry({ id: 1, chatId: "chat-raw-error" }));

    const errorEvents = events.filter((e) => e.kind === "error");
    expect(errorEvents.length).toBeGreaterThan(0);
    const scheduled = errorEvents.find(
      (e) =>
        typeof e.payload.message === "string" &&
        parseProviderRetryEventMessage(e.payload.message)?.event === "provider_retry_scheduled",
    );
    expect(scheduled).toBeDefined();
    const message = scheduled?.payload.message;
    if (typeof message !== "string") throw new Error("Expected string provider retry payload");
    const parsed = parseProviderRetryEventMessage(message);
    expect(parsed?.reasonCode).toBe("provider_rate_limited");
    expect(parsed?.attempt).toBe(1);
    expect(parsed?.scope).toBe("session_start");
    expect(parsed?.messagePreview).toBe("upstream rate limited — please retry shortly");

    await sm.shutdown();
  });

  it("retry_scheduled rawError is REDACTED — credentials in err.message never reach the chat event", async () => {
    // Regression guard for the Codex P1 finding on PR #975: an
    // `agentRuntimeConfig.gitRepos[].url` carrying a PAT or basic-auth
    // pair (the runtime schema is `z.string().min(1)`, not the stricter
    // org-settings repoUrlSchema) gets echoed back by git verbatim in the
    // resulting `GitMirrorError` message. Surfacing that into a chat-visible
    // event would leak the credential. `redactErrorPreview` is the boundary —
    // this test pins it end-to-end so a future refactor can't drop the
    // sanitisation call and pass unit tests in isolation.
    const handler: AgentHandler = {
      start: vi
        .fn()
        .mockRejectedValue(
          new FakeRateLimit(
            "git clone https://user:ghp_AbCdEf0123456789abcdef0123456789abcd@github.com/acme/private.git exited with code 128",
          ),
        ),
      resume: vi.fn(),
      inject: vi.fn(),
      suspend: vi.fn().mockResolvedValue(undefined),
      shutdown: vi.fn().mockResolvedValue(undefined),
    };
    const events: SessionEvent[] = [];
    const sm = makeRuntime({
      handlers: [handler],
      onSessionEvent: (_chat, ev) => events.push(ev),
    });

    await sm.dispatch(mockEntry({ id: 1, chatId: "chat-redact" }));

    const scheduled = events.find(
      (e): e is Extract<SessionEvent, { kind: "error" }> =>
        e.kind === "error" &&
        typeof e.payload.message === "string" &&
        parseProviderRetryEventMessage(e.payload.message)?.event === "provider_retry_scheduled",
    );
    expect(scheduled).toBeDefined();
    const encoded = scheduled?.payload.message ?? "";
    // The PAT must not appear anywhere in the chat-visible payload.
    expect(encoded).not.toContain("ghp_AbCdEf0123456789abcdef0123456789abcd");
    expect(encoded).not.toContain("user:ghp_");
    // The redacted form should still leave the repo host/path so an operator
    // can tell which clone failed.
    expect(encoded).toContain("github.com/acme/private.git");
    expect(encoded).toContain("[REDACTED]");

    await sm.shutdown();
  });

  it("user message during retry window triggers an immediate retry", async () => {
    const failing: AgentHandler = {
      start: vi.fn().mockRejectedValue(new FakeRateLimit("rate limited")),
      resume: vi.fn(),
      inject: vi.fn(),
      suspend: vi.fn().mockResolvedValue(undefined),
      shutdown: vi.fn().mockResolvedValue(undefined),
    };
    const recovered: AgentHandler = {
      start: vi.fn().mockResolvedValue({
        sessionId: "session-after-retry",
        route: { kind: "owned" as const, mode: "queued" as const },
      }),
      resume: vi.fn().mockResolvedValue({
        sessionId: "session-after-retry",
        route: { kind: "owned" as const, mode: "queued" as const },
      }),
      inject: vi.fn(),
      suspend: vi.fn().mockResolvedValue(undefined),
      shutdown: vi.fn().mockResolvedValue(undefined),
    };
    const sm = makeRuntime({ handlers: [failing, recovered] });

    await sm.dispatch(mockEntry({ id: 1, chatId: "chat-imm" }));
    // Entry survives transient failure.
    expect(sm.totalCount).toBe(1);

    // Second dispatch with retry pending: should trigger immediate retry,
    // which builds a fresh handler from the factory (recovered).
    await sm.dispatch(mockEntry({ id: 2, chatId: "chat-imm" }));
    await new Promise<void>((resolve) => setTimeout(resolve, 20));

    // First handler.start rejected (transient), so no claudeSessionId was
    // captured. The retry path falls back to start() on the new handler.
    expect(recovered.start).toHaveBeenCalled();

    await sm.shutdown();
  });

  it("re-resolves Remote authority before a retry replacement and switches repo A to B", async () => {
    const failing: AgentHandler = {
      start: vi.fn().mockRejectedValue(new FakeRateLimit("rate limited")),
      resume: vi.fn(),
      inject: vi.fn(),
      suspend: vi.fn().mockResolvedValue(undefined),
      shutdown: vi.fn().mockResolvedValue(undefined),
    };
    const recovered: AgentHandler = {
      start: vi.fn().mockResolvedValue({
        sessionId: "session-after-retry",
        route: { kind: "owned" as const, mode: "queued" as const },
      }),
      resume: vi.fn(),
      inject: vi.fn(),
      suspend: vi.fn().mockResolvedValue(undefined),
      shutdown: vi.fn().mockResolvedValue(undefined),
    };
    const handlerConfig: HandlerConfig = {
      workspaceRoot: "/tmp/test-retry-authority",
      runtimeProvider: "codex",
      contextSourceKind: "external",
      contextTreeRepository: "acme/tree-a",
      contextTreeRef: "main",
    };
    let reads = 0;
    const sm = makeRuntime({
      handlers: [failing, recovered],
      handlerConfig,
      resolveContextSource: async () => {
        reads += 1;
        return reads === 1
          ? { kind: "external", repository: "acme/tree-a", ref: "main" }
          : { kind: "external", repository: "acme/tree-b", ref: "release" };
      },
    });

    await sm.dispatch(mockEntry({ id: 1, chatId: "chat-retry-rebind" }));
    await sm.dispatch(mockEntry({ id: 2, chatId: "chat-retry-rebind" }));
    await new Promise<void>((resolve) => setTimeout(resolve, 20));

    expect(recovered.start).toHaveBeenCalled();
    expect(reads).toBeGreaterThanOrEqual(2);
    expect(handlerConfig).toMatchObject({
      contextSourceKind: "external",
      contextTreeRepository: "acme/tree-b",
      contextTreeRef: "release",
    });
    await sm.shutdown();
  });

  it.each([
    "unknown",
    "invalid",
  ] as const)("does not restart a prior external source during timed retry when authority becomes %s", async (reason) => {
    vi.useFakeTimers();
    try {
      const failing: AgentHandler = {
        start: vi.fn().mockRejectedValue(new FakeRateLimit("rate limited")),
        resume: vi.fn(),
        inject: vi.fn(),
        suspend: vi.fn().mockResolvedValue(undefined),
        shutdown: vi.fn().mockResolvedValue(undefined),
      };
      const recovered: AgentHandler = {
        start: vi.fn().mockResolvedValue({
          sessionId: "must-not-start",
          route: { kind: "owned" as const, mode: "queued" as const },
        }),
        resume: vi.fn(),
        inject: vi.fn(),
        suspend: vi.fn().mockResolvedValue(undefined),
        shutdown: vi.fn().mockResolvedValue(undefined),
      };
      const handlerConfig: HandlerConfig = {
        workspaceRoot: "/tmp/test-retry-frozen",
        runtimeProvider: "codex",
        contextSourceKind: "external",
        contextTreeRepository: "acme/tree-a",
        contextTreeRef: "main",
      };
      let current: ContextSource = { kind: "external", repository: "acme/tree-a", ref: "main" };
      const sm = makeRuntime({
        handlers: [failing, recovered],
        handlerConfig,
        resolveContextSource: async () => current,
      });

      await sm.dispatch(mockEntry({ id: 1, chatId: `chat-retry-${reason}` }));
      current = { kind: "none", reason };
      await vi.advanceTimersByTimeAsync(1_000);

      expect(recovered.start).not.toHaveBeenCalled();
      expect(handlerConfig).toMatchObject({
        contextSourceKind: "external",
        contextTreeRepository: "acme/tree-a",
      });
      await sm.shutdown();
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the previous 404 transient availability set when a retry re-materializes attachments", async () => {
    const imageId = "11111111-1111-4111-8111-111111111111";
    const home = mkdtempSync(join(tmpdir(), "ft-retry-attachment-"));
    vi.stubEnv("FIRST_TREE_HOME", home);
    try {
      const fetchAttachment = vi
        .fn()
        .mockRejectedValueOnce(new SdkError(404, "Not Found"))
        .mockResolvedValue({ bytes: Buffer.from("png bytes") });
      const sdk = { ...mockSdk().sdk, fetchAttachment } as unknown as FirstTreeHubSDK;

      const firstMessages: SessionMessage[] = [];
      const retryMessages: SessionMessage[] = [];
      const failing: AgentHandler = {
        start: vi.fn(async (message: SessionMessage) => {
          firstMessages.push(message);
          throw new FakeRateLimit("rate limited");
        }),
        resume: vi.fn(),
        inject: vi.fn(),
        suspend: vi.fn().mockResolvedValue(undefined),
        shutdown: vi.fn().mockResolvedValue(undefined),
      };
      const recovered: AgentHandler = {
        start: vi.fn(async (message: SessionMessage) => {
          retryMessages.push(message);
          return { sessionId: "session-after-retry", route: { kind: "owned" as const, mode: "queued" as const } };
        }),
        resume: vi.fn(),
        inject: vi.fn(),
        suspend: vi.fn().mockResolvedValue(undefined),
        shutdown: vi.fn().mockResolvedValue(undefined),
      };
      const sm = makeRuntime({ handlers: [failing, recovered], sdk });

      const base = mockEntry({ id: 1, chatId: "chat-retry-att" });
      await sm.dispatch({
        ...base,
        message: {
          ...base.message,
          format: "file",
          content: { imageId, mimeType: "image/png", filename: "one.png" },
        },
      } as InboxEntryWithMessage);

      // First pass: the eager fetch 404'd, so the message carries the
      // transient unavailable set.
      expect(firstMessages).toHaveLength(1);
      expect(firstMessages[0]?.unavailableAttachmentIds?.has(imageId)).toBe(true);

      // Immediate retry on the same message instance: the fetch now succeeds,
      // so the stale 404 verdict must be gone.
      await sm.dispatch(mockEntry({ id: 2, chatId: "chat-retry-att" }));
      await new Promise<void>((resolve) => setTimeout(resolve, 20));

      expect(retryMessages).toHaveLength(1);
      expect(retryMessages[0]?.unavailableAttachmentIds).toBeUndefined();

      await sm.shutdown();
    } finally {
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("parks managed-Skill unsafe resume retries past the old exhaustion boundary and drains head then tail once", async () => {
    vi.useFakeTimers();
    try {
      const ackEntry = vi.fn<(entryId: number) => Promise<void>>().mockResolvedValue(undefined);
      const recoverChat = vi.fn<(chatId: string) => Promise<void>>().mockResolvedValue(undefined);
      const events: SessionEvent[] = [];
      let initialCtx: SessionContext | undefined;
      let initialMessage: SessionMessage | undefined;
      let recoveredCtx: SessionContext | undefined;
      let recoveredHead: SessionMessage | undefined;
      const recoveredTail: SessionMessage[] = [];
      const established: AgentHandler = {
        start: vi.fn(async (message, ctx) => {
          initialMessage = message;
          initialCtx = ctx;
          return { sessionId: "existing-opencode-session", route: { kind: "owned" as const, mode: "queued" as const } };
        }),
        resume: vi.fn().mockRejectedValue(new ManagedSkillsUnsafeDiscoveryError("unsafe discovery on resume")),
        inject: vi.fn(),
        suspend: vi.fn().mockResolvedValue(undefined),
        shutdown: vi.fn().mockResolvedValue(undefined),
      };
      const unsafeRetries = Array.from(
        { length: 5 },
        (_, index): AgentHandler => ({
          start: vi.fn(),
          resume: vi.fn().mockRejectedValue(new ManagedSkillsUnsafeDiscoveryError(`opaque unsafe retry ${index + 1}`)),
          inject: vi.fn(),
          suspend: vi.fn().mockResolvedValue(undefined),
          shutdown: vi.fn().mockResolvedValue(undefined),
        }),
      );
      const recovered: AgentHandler = {
        start: vi.fn(),
        resume: vi.fn(async (message, sessionId, ctx) => {
          recoveredHead = message;
          recoveredCtx = ctx;
          return { sessionId: sessionId, route: { kind: "owned" as const, mode: "queued" as const } };
        }),
        inject: vi.fn((message) => {
          recoveredTail.push(message);
          return { kind: "owned", mode: "queued" } as const;
        }),
        suspend: vi.fn().mockResolvedValue(undefined),
        shutdown: vi.fn().mockResolvedValue(undefined),
      };
      const sm = makeRuntime({
        handlers: [established, ...unsafeRetries, recovered],
        ackEntry,
        recoverChat,
        onSessionEvent: (_chatId, event) => events.push(event),
      });

      await sm.dispatch(mockEntry({ id: 1, chatId: "chat-unsafe-resume", messageId: "msg-seed" }));
      if (!initialCtx || !initialMessage) throw new Error("initial OpenCode session was not captured");
      await initialCtx.finishTurn(initialMessage, { status: "success", terminal: true });
      ackEntry.mockClear();
      await sm.handleCommand("chat-unsafe-resume", "session:suspend");

      await sm.dispatch(mockEntry({ id: 2, chatId: "chat-unsafe-resume", messageId: "msg-head" }));
      await sm.dispatch(mockEntry({ id: 3, chatId: "chat-unsafe-resume", messageId: "msg-tail" }));

      // New input must remain behind the retry head instead of forcing an
      // immediate safety retry.
      expect(unsafeRetries[0]?.resume).not.toHaveBeenCalled();
      expect(ackEntry).not.toHaveBeenCalled();

      for (const delayMs of [1_000, 2_000, 4_000, 8_000, 16_000]) {
        await vi.advanceTimersByTimeAsync(delayMs);
      }

      // 31 virtual seconds crosses the former 5s + 15s unknown-exhaustion
      // boundary. The same head and tail remain locally owned and unacked.
      expect(unsafeRetries.every((handler) => vi.mocked(handler.resume).mock.calls.length === 1)).toBe(true);
      expect(recovered.resume).not.toHaveBeenCalled();
      expect(ackEntry).not.toHaveBeenCalled();
      expect(recoverChat).not.toHaveBeenCalled();
      const resilienceEvents = events
        .filter((event): event is Extract<SessionEvent, { kind: "error" }> => event.kind === "error")
        .map((event) => parseProviderRetryEventMessage(event.payload.message))
        .filter((event) => event !== null);
      expect(resilienceEvents.some((event) => event.event === "provider_retry_exhausted")).toBe(false);
      expect(resilienceEvents.some((event) => event.event === "provider_failure_terminal")).toBe(false);
      expect(
        resilienceEvents.filter((event) => event.event === "provider_retry_scheduled").map((event) => event.delayMs),
      ).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 32_000]);

      await vi.advanceTimersByTimeAsync(32_000);
      expect(recovered.resume).toHaveBeenCalledTimes(1);
      expect(recovered.resume).toHaveBeenCalledWith(
        expect.objectContaining({ id: "msg-head" }),
        "existing-opencode-session",
        expect.anything(),
        expect.anything(),
      );
      expect(recovered.inject).toHaveBeenCalledTimes(1);
      expect(recoveredTail.map((message) => message.id)).toEqual(["msg-tail"]);
      expect(ackEntry).not.toHaveBeenCalled();
      if (!recoveredCtx || !recoveredHead || !recoveredTail[0]) {
        throw new Error("recovered FIFO delivery was not captured");
      }

      await recoveredCtx.finishTurn(recoveredHead, { status: "success", terminal: true });
      await recoveredCtx.finishTurn(recoveredTail[0], { status: "success", terminal: true });

      expect(ackEntry).toHaveBeenNthCalledWith(1, 2);
      expect(ackEntry).toHaveBeenNthCalledWith(2, 3);
      expect(recoverChat).not.toHaveBeenCalled();
      await sm.shutdown();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps fresh-start unsafe discovery unacked and cancels its bounded retry on suspend", async () => {
    vi.useFakeTimers();
    try {
      const ackEntry = vi.fn<(entryId: number) => Promise<void>>().mockResolvedValue(undefined);
      const recoverChat = vi.fn<(chatId: string) => Promise<void>>().mockResolvedValue(undefined);
      const retryStart = vi.fn().mockRejectedValue(new ManagedSkillsUnsafeDiscoveryError("unsafe fresh start"));
      const first: AgentHandler = {
        start: retryStart,
        resume: vi.fn(),
        inject: vi.fn(),
        suspend: vi.fn().mockResolvedValue(undefined),
        shutdown: vi.fn().mockResolvedValue(undefined),
      };
      const shouldStayUnused: AgentHandler = {
        start: vi.fn().mockRejectedValue(new ManagedSkillsUnsafeDiscoveryError("late unsafe retry")),
        resume: vi.fn(),
        inject: vi.fn(),
        suspend: vi.fn().mockResolvedValue(undefined),
        shutdown: vi.fn().mockResolvedValue(undefined),
      };
      const sm = makeRuntime({ handlers: [first, shouldStayUnused], ackEntry, recoverChat });

      await sm.dispatch(mockEntry({ id: 10, chatId: "chat-unsafe-start-suspend", messageId: "msg-head" }));
      await sm.dispatch(mockEntry({ id: 11, chatId: "chat-unsafe-start-suspend", messageId: "msg-tail" }));
      expect(retryStart).toHaveBeenCalledTimes(1);
      expect(shouldStayUnused.start).not.toHaveBeenCalled();

      await sm.handleCommand("chat-unsafe-start-suspend", "session:suspend");
      await sm.handleCommand("chat-unsafe-start-suspend", "session:resume");
      await vi.advanceTimersByTimeAsync(60_000);

      expect(shouldStayUnused.start).not.toHaveBeenCalled();
      expect(ackEntry).not.toHaveBeenCalled();
      expect(recoverChat).toHaveBeenCalledTimes(1);
      expect(recoverChat).toHaveBeenCalledWith("chat-unsafe-start-suspend");
      await sm.shutdown();
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels a fresh-start unsafe retry on shutdown without terminally settling its FIFO work", async () => {
    vi.useFakeTimers();
    try {
      const ackEntry = vi.fn<(entryId: number) => Promise<void>>().mockResolvedValue(undefined);
      const first: AgentHandler = {
        start: vi.fn().mockRejectedValue(new ManagedSkillsUnsafeDiscoveryError("unsafe fresh start")),
        resume: vi.fn(),
        inject: vi.fn(),
        suspend: vi.fn().mockResolvedValue(undefined),
        shutdown: vi.fn().mockResolvedValue(undefined),
      };
      const shouldStayUnused: AgentHandler = {
        start: vi.fn().mockRejectedValue(new ManagedSkillsUnsafeDiscoveryError("late unsafe retry")),
        resume: vi.fn(),
        inject: vi.fn(),
        suspend: vi.fn().mockResolvedValue(undefined),
        shutdown: vi.fn().mockResolvedValue(undefined),
      };
      const sm = makeRuntime({ handlers: [first, shouldStayUnused], ackEntry });

      await sm.dispatch(mockEntry({ id: 20, chatId: "chat-unsafe-start-shutdown", messageId: "msg-head" }));
      await sm.dispatch(mockEntry({ id: 21, chatId: "chat-unsafe-start-shutdown", messageId: "msg-tail" }));
      await sm.shutdown();
      await vi.advanceTimersByTimeAsync(60_000);

      expect(shouldStayUnused.start).not.toHaveBeenCalled();
      expect(ackEntry).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("manual suspend during retry backoff cancels the retry and leaves work for recovery", async () => {
    vi.useFakeTimers();
    try {
      const failing: AgentHandler = {
        start: vi.fn().mockRejectedValue(new FakeRateLimit("rate limited")),
        resume: vi.fn(),
        inject: vi.fn(),
        suspend: vi.fn().mockResolvedValue(undefined),
        shutdown: vi.fn().mockResolvedValue(undefined),
      };
      const recovered: AgentHandler = {
        start: vi.fn().mockResolvedValue({
          sessionId: "session-after-retry",
          route: { kind: "owned" as const, mode: "queued" as const },
        }),
        resume: vi.fn().mockResolvedValue({
          sessionId: "session-after-retry",
          route: { kind: "owned" as const, mode: "queued" as const },
        }),
        inject: vi.fn(),
        suspend: vi.fn().mockResolvedValue(undefined),
        shutdown: vi.fn().mockResolvedValue(undefined),
      };
      const recoverChat = vi.fn<(chatId: string) => Promise<void>>().mockResolvedValue(undefined);
      const sm = makeRuntime({ handlers: [failing, recovered], recoverChat });

      await sm.dispatch(mockEntry({ id: 1, chatId: "chat-suspend-retry", messageId: "msg-retry-1" }));
      await sm.handleCommand("chat-suspend-retry", "session:suspend");

      await vi.advanceTimersByTimeAsync(5_000);
      expect(recovered.start).not.toHaveBeenCalled();
      expect(recoverChat).not.toHaveBeenCalled();

      await sm.dispatch(mockEntry({ id: 2, chatId: "chat-suspend-retry", messageId: "msg-retry-2" }));
      expect(recoverChat).toHaveBeenCalledWith("chat-suspend-retry");
      expect(recovered.start).not.toHaveBeenCalled();

      await sm.shutdown();
    } finally {
      vi.useRealTimers();
    }
  });

  it("queues newer retry-window messages behind the original unconsumed prefix", async () => {
    const ackEntry = vi.fn<(entryId: number) => Promise<void>>().mockResolvedValue(undefined);
    const recoverChat = vi.fn<(chatId: string) => Promise<void>>().mockResolvedValue(undefined);
    const capturedCtx: SessionContext[] = [];
    const startedMessages: SessionMessage[] = [];
    const injected: SessionMessage[] = [];
    const failing: AgentHandler = {
      start: vi.fn().mockRejectedValue(new FakeRateLimit("rate limited")),
      resume: vi.fn(),
      inject: vi.fn(),
      suspend: vi.fn().mockResolvedValue(undefined),
      shutdown: vi.fn().mockResolvedValue(undefined),
    };
    const recovered: AgentHandler = {
      start: vi.fn(async (message, ctx) => {
        startedMessages.push(message);
        capturedCtx.push(ctx);
        return { sessionId: "session-after-retry", route: { kind: "owned" as const, mode: "queued" as const } };
      }),
      resume: vi.fn().mockResolvedValue({
        sessionId: "session-after-retry",
        route: { kind: "owned" as const, mode: "queued" as const },
      }),
      inject: vi.fn((message) => {
        injected.push(message);
        return { kind: "owned", mode: "queued" } as const;
      }),
      suspend: vi.fn().mockResolvedValue(undefined),
      shutdown: vi.fn().mockResolvedValue(undefined),
    };
    const sm = makeRuntime({ handlers: [failing, recovered], ackEntry, recoverChat });

    await sm.dispatch(mockEntry({ id: 1, chatId: "chat-prefix", messageId: "msg-1" }));
    await sm.dispatch(mockEntry({ id: 2, chatId: "chat-prefix", messageId: "msg-2" }));
    await vi.waitFor(() => expect(recovered.start).toHaveBeenCalledTimes(1));

    expect(startedMessages[0]?.id).toBe("msg-1");
    expect(injected.map((message) => message.id)).toEqual(["msg-2"]);

    await capturedCtx[0]?.finishTurn(startedMessages[0] as SessionMessage, { status: "success", terminal: true });
    await capturedCtx[0]?.finishTurn(injected[0] as SessionMessage, { status: "success", terminal: true });

    expect(ackEntry).toHaveBeenNthCalledWith(1, 1);
    expect(ackEntry).toHaveBeenNthCalledWith(2, 2);
    expect(recoverChat).not.toHaveBeenCalled();

    await sm.shutdown();
  });

  it("retries the message that failed resume and drains newer work behind it", async () => {
    const ackEntry = vi.fn<(entryId: number) => Promise<void>>().mockResolvedValue(undefined);
    const recoverChat = vi.fn<(chatId: string) => Promise<void>>().mockResolvedValue(undefined);
    let initialCtx: SessionContext | undefined;
    let initialMessage: SessionMessage | undefined;
    let retryCtx: SessionContext | undefined;
    let retryMessage: SessionMessage | undefined;
    const injected: SessionMessage[] = [];
    const established: AgentHandler = {
      start: vi.fn(async (message, ctx) => {
        initialMessage = message;
        initialCtx = ctx;
        return { sessionId: "established-session", route: { kind: "owned" as const, mode: "queued" as const } };
      }),
      resume: vi.fn().mockRejectedValue(new FakeRateLimit("resume transport failed")),
      inject: vi.fn(),
      suspend: vi.fn().mockResolvedValue(undefined),
      shutdown: vi.fn().mockResolvedValue(undefined),
    };
    const recovered: AgentHandler = {
      start: vi.fn(),
      resume: vi.fn(async (message, _sessionId, ctx) => {
        retryMessage = message;
        retryCtx = ctx;
        return { sessionId: "resumed-session", route: { kind: "owned" as const, mode: "queued" as const } };
      }),
      inject: vi.fn((message) => {
        injected.push(message);
        return { kind: "owned", mode: "queued" } as const;
      }),
      suspend: vi.fn().mockResolvedValue(undefined),
      shutdown: vi.fn().mockResolvedValue(undefined),
    };
    const sm = makeRuntime({ handlers: [established, recovered], ackEntry, recoverChat });

    await sm.dispatch(mockEntry({ id: 1, chatId: "chat-resume-head", messageId: "msg-1" }));
    if (!initialCtx || !initialMessage) throw new Error("initial session was not captured");
    await initialCtx.finishTurn(initialMessage, { status: "success", terminal: true });
    await sm.handleCommand("chat-resume-head", "session:suspend");

    await sm.dispatch(mockEntry({ id: 2, chatId: "chat-resume-head", messageId: "msg-2" }));
    await sm.dispatch(mockEntry({ id: 3, chatId: "chat-resume-head", messageId: "msg-3" }));
    await vi.waitFor(() => expect(recovered.resume).toHaveBeenCalledTimes(1));

    expect(retryMessage?.id).toBe("msg-2");
    expect(retryMessage?.inboxEntryId).toBe(2);
    expect(retryMessage?.id).not.toBe("msg-1");
    expect(injected.map((message) => message.id)).toEqual(["msg-3"]);
    if (!retryCtx || !retryMessage || !injected[0]) throw new Error("retry routing was not captured");

    await retryCtx.finishTurn(retryMessage, { status: "success", terminal: true });
    await retryCtx.finishTurn(injected[0], { status: "success", terminal: true });

    expect(ackEntry).toHaveBeenNthCalledWith(1, 1);
    expect(ackEntry).toHaveBeenNthCalledWith(2, 2);
    expect(ackEntry).toHaveBeenNthCalledWith(3, 3);
    expect(recoverChat).not.toHaveBeenCalled();
    expect(sm.activeCount).toBe(1);

    await sm.shutdown();
  });

  it("moves a tail that arrives during a pending resume onto the retry handler", async () => {
    vi.useFakeTimers();
    try {
      const ackEntry = vi.fn<(entryId: number) => Promise<void>>().mockResolvedValue(undefined);
      let initialCtx: SessionContext | undefined;
      let initialMessage: SessionMessage | undefined;
      let retryCtx: SessionContext | undefined;
      let retryMessage: SessionMessage | undefined;
      let rejectResume: ((reason?: unknown) => void) | undefined;
      let signalResumeStarted: (() => void) | undefined;
      const resumeStarted = new Promise<void>((resolve) => {
        signalResumeStarted = resolve;
      });
      const pendingResume = new Promise<string>((_resolve, reject) => {
        rejectResume = reject;
      });
      const injected: SessionMessage[] = [];
      const established: AgentHandler = {
        start: vi.fn(async (message, ctx) => {
          initialMessage = message;
          initialCtx = ctx;
          return { sessionId: "deferred-resume-session", route: { kind: "owned" as const, mode: "queued" as const } };
        }),
        resume: vi.fn(() => {
          signalResumeStarted?.();
          return pendingResume.then((sessionId) => ({
            sessionId,
            route: { kind: "owned" as const, mode: "queued" as const },
          }));
        }),
        inject: vi.fn(),
        suspend: vi.fn().mockResolvedValue(undefined),
        shutdown: vi.fn().mockResolvedValue(undefined),
      };
      const recovered: AgentHandler = {
        start: vi.fn(),
        resume: vi.fn(async (message, _sessionId, ctx) => {
          retryMessage = message;
          retryCtx = ctx;
          return { sessionId: "deferred-resume-recovered", route: { kind: "owned" as const, mode: "queued" as const } };
        }),
        inject: vi.fn((message) => {
          injected.push(message);
          return { kind: "owned", mode: "queued" } as const;
        }),
        suspend: vi.fn().mockResolvedValue(undefined),
        shutdown: vi.fn().mockResolvedValue(undefined),
      };
      const sm = makeRuntime({ handlers: [established, recovered], ackEntry });

      await sm.dispatch(mockEntry({ id: 1, chatId: "chat-pending-resume", messageId: "msg-1" }));
      if (!initialCtx || !initialMessage) throw new Error("initial deferred session was not captured");
      await initialCtx.finishTurn(initialMessage, { status: "success", terminal: true });
      await sm.handleCommand("chat-pending-resume", "session:suspend");

      const headDispatch = sm.dispatch(mockEntry({ id: 2, chatId: "chat-pending-resume", messageId: "msg-2" }));
      await resumeStarted;
      await sm.dispatch(mockEntry({ id: 3, chatId: "chat-pending-resume", messageId: "msg-3" }));
      expect(established.inject).not.toHaveBeenCalled();

      rejectResume?.(new FakeRateLimit("deferred resume transport failed"));
      await headDispatch;
      await vi.advanceTimersByTimeAsync(1_000);

      expect(recovered.resume).toHaveBeenCalledTimes(1);
      expect(retryMessage?.id).toBe("msg-2");
      expect(injected.map((message) => message.id)).toEqual(["msg-3"]);
      if (!retryCtx || !retryMessage || !injected[0]) throw new Error("deferred retry routing was not captured");

      await retryCtx.finishTurn(retryMessage, { status: "success", terminal: true });
      await retryCtx.finishTurn(injected[0], { status: "success", terminal: true });

      expect(ackEntry).toHaveBeenNthCalledWith(1, 1);
      expect(ackEntry).toHaveBeenNthCalledWith(2, 2);
      expect(ackEntry).toHaveBeenNthCalledWith(3, 3);

      await sm.shutdown();
    } finally {
      vi.useRealTimers();
    }
  });

  it("retries a control resume without replaying the previous user message", async () => {
    vi.useFakeTimers();
    try {
      let initialCtx: SessionContext | undefined;
      let initialMessage: SessionMessage | undefined;
      const established: AgentHandler = {
        start: vi.fn(async (message, ctx) => {
          initialMessage = message;
          initialCtx = ctx;
          return { sessionId: "control-session", route: { kind: "owned" as const, mode: "queued" as const } };
        }),
        resume: vi.fn().mockRejectedValue(new FakeRateLimit("control resume transport failed")),
        inject: vi.fn(),
        suspend: vi.fn().mockResolvedValue(undefined),
        shutdown: vi.fn().mockResolvedValue(undefined),
      };
      const recovered: AgentHandler = {
        start: vi.fn(),
        resume: vi.fn().mockResolvedValue({
          sessionId: "control-session-resumed",
          route: { kind: "owned" as const, mode: "queued" as const },
        }),
        inject: vi.fn(),
        suspend: vi.fn().mockResolvedValue(undefined),
        shutdown: vi.fn().mockResolvedValue(undefined),
      };
      const sm = makeRuntime({ handlers: [established, recovered] });

      await sm.dispatch(mockEntry({ id: 1, chatId: "chat-control-retry", messageId: "old-user-message" }));
      if (!initialCtx || !initialMessage) throw new Error("initial control session was not captured");
      await initialCtx.finishTurn(initialMessage, { status: "success", terminal: true });
      await sm.handleCommand("chat-control-retry", "session:suspend");
      await sm.handleCommand("chat-control-retry", "session:resume");
      await vi.advanceTimersByTimeAsync(1_000);

      expect(recovered.resume).toHaveBeenCalledWith(undefined, "control-session", expect.anything());
      expect(recovered.start).not.toHaveBeenCalled();

      await sm.shutdown();
    } finally {
      vi.useRealTimers();
    }
  });
});
