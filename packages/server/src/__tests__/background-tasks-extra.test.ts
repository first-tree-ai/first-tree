import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const loggerMocks = {
  debug: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
};

const serviceMocks = {
  cleanupStaleClients: vi.fn(),
  cleanupStalePresence: vi.fn(),
  cronStart: vi.fn(),
  cronStop: vi.fn(),
  evaluateContextTreeIoSessionEvents: vi.fn(),
  heartbeatInstance: vi.fn(),
  markStaleAgents: vi.fn(),
  notifyAgentEvent: vi.fn(),
  pruneStaleSilentEntries: vi.fn(),
  sweepChatArchive: vi.fn(),
  sweepExpiredMessageAttachments: vi.fn(),
};

const mockedModules = [
  "../observability/index.js",
  "../services/attachment.js",
  "../services/chat/workspace/archive.js",
  "../services/runtime/client.js",
  "../services/chat/scheduled-jobs/scheduler.js",
  "../services/chat/inbox.js",
  "../services/context-tree/io.js",
  "../services/notification.js",
  "../services/runtime/presence.js",
];

function mockBackgroundTaskDependencies(): void {
  vi.doMock("../observability/index.js", () => ({
    createLogger: () => loggerMocks,
  }));
  vi.doMock("../services/attachment.js", () => ({
    backfillExternalAttachmentsToPostgres: vi.fn().mockResolvedValue({ migrated: 0, skipped: 0 }),
    sweepOrphanAttachments: vi.fn().mockResolvedValue({ examined: 0, deleted: 0 }),
    sweepExpiredMessageAttachments: serviceMocks.sweepExpiredMessageAttachments,
  }));
  vi.doMock("../services/chat/workspace/archive.js", () => ({
    sweepChatArchive: serviceMocks.sweepChatArchive,
  }));
  vi.doMock("../services/runtime/client.js", () => ({
    cleanupStaleClients: serviceMocks.cleanupStaleClients,
  }));
  vi.doMock("../services/chat/scheduled-jobs/scheduler.js", () => ({
    createCronScheduler: () => ({
      start: serviceMocks.cronStart,
      stop: serviceMocks.cronStop,
    }),
  }));
  vi.doMock("../services/chat/inbox.js", () => ({
    pruneStaleSilentEntries: serviceMocks.pruneStaleSilentEntries,
  }));
  vi.doMock("../services/context-tree/io.js", () => ({
    evaluateContextTreeIoSessionEvents: serviceMocks.evaluateContextTreeIoSessionEvents,
  }));
  vi.doMock("../services/notification.js", () => ({
    notifyAgentEvent: serviceMocks.notifyAgentEvent,
  }));
  vi.doMock("../services/runtime/presence.js", () => ({
    cleanupStalePresence: serviceMocks.cleanupStalePresence,
    heartbeatInstance: serviceMocks.heartbeatInstance,
    markStaleAgents: serviceMocks.markStaleAgents,
  }));
}

function makeApp(archiveSweepIntervalSeconds = 30, retentionDeleteEnabled?: boolean): FastifyInstance {
  return {
    config: {
      attachments: {
        organizationObjectQuota: 10_000,
        ...(retentionDeleteEnabled === undefined ? {} : { retention: { deleteEnabled: retentionDeleteEnabled } }),
      },
      runtime: {
        archiveMappedIdleSeconds: 3_600,
        archiveSweepIntervalSeconds,
        presenceCleanupSeconds: 60,
        pollingIntervalSeconds: 5,
      },
    },
    db: { name: "db" },
  } as unknown as FastifyInstance;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  vi.clearAllMocks();
  mockBackgroundTaskDependencies();
  serviceMocks.cleanupStaleClients.mockResolvedValue(undefined);
  serviceMocks.cleanupStalePresence.mockResolvedValue(undefined);
  serviceMocks.cronStop.mockResolvedValue(undefined);
  serviceMocks.evaluateContextTreeIoSessionEvents.mockResolvedValue({
    evaluatedEvents: 0,
    nextOrganizationPageAfter: null,
  });
  serviceMocks.heartbeatInstance.mockResolvedValue(undefined);
  serviceMocks.markStaleAgents.mockResolvedValue([]);
  serviceMocks.notifyAgentEvent.mockResolvedValue(undefined);
  serviceMocks.pruneStaleSilentEntries.mockResolvedValue({ ackedDeleted: 0, stalePendingDeleted: 0 });
  serviceMocks.sweepChatArchive.mockResolvedValue({ mappedRowsArchived: 0, unmappedRowsArchived: 0 });
  serviceMocks.sweepExpiredMessageAttachments.mockResolvedValue({
    eligibleObjects: 0,
    eligibleBytes: 0,
    deleted: 0,
    reclaimedBytes: 0,
    batches: 0,
  });
});

afterEach(() => {
  vi.useRealTimers();
  for (const moduleId of mockedModules) {
    vi.doUnmock(moduleId);
  }
  vi.resetModules();
});

describe("createBackgroundTasks", () => {
  it("runs heartbeat, inbox prune, archive sweep, and stale-agent notification intervals", async () => {
    const { createBackgroundTasks } = await import("../services/background-tasks.js");
    serviceMocks.pruneStaleSilentEntries.mockResolvedValue({ ackedDeleted: 2, stalePendingDeleted: 1 });
    serviceMocks.markStaleAgents.mockResolvedValue(["agent_1", "agent_2"]);
    serviceMocks.sweepChatArchive.mockResolvedValue({ mappedRowsArchived: 1, unmappedRowsArchived: 1 });
    const app = makeApp(30);
    const tasks = createBackgroundTasks(app, "srv_1");

    tasks.start();
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.advanceTimersByTimeAsync(30_000);

    expect(serviceMocks.heartbeatInstance).toHaveBeenCalledWith(app.db, "srv_1");
    expect(serviceMocks.cronStart).toHaveBeenCalledOnce();
    expect(serviceMocks.cleanupStalePresence).toHaveBeenCalledWith(app.db, 60);
    expect(serviceMocks.cleanupStaleClients).toHaveBeenCalledWith(app.db, 60);
    expect(serviceMocks.pruneStaleSilentEntries).toHaveBeenCalledWith(app.db);
    expect(serviceMocks.sweepChatArchive).toHaveBeenCalledWith(app.db, { mappedIdleSeconds: 3_600 });
    expect(serviceMocks.notifyAgentEvent).toHaveBeenCalledWith(app.db, "agent_1", "agent_stale", "medium");
    expect(serviceMocks.notifyAgentEvent).toHaveBeenCalledWith(app.db, "agent_2", "agent_stale", "medium");
    expect(loggerMocks.debug).toHaveBeenCalledWith(
      { ackedDeleted: 2, stalePendingDeleted: 1 },
      "pruned silent inbox rows",
    );
    expect(loggerMocks.info).toHaveBeenCalledWith(
      { agentIds: ["agent_1", "agent_2"], count: 2 },
      "marked agents as stale",
    );
    expect(loggerMocks.info).toHaveBeenCalledWith(
      { mappedRowsArchived: 1, unmappedRowsArchived: 1 },
      "chat auto-archive sweep flipped rows to archived",
    );

    await tasks.stop();
    expect(serviceMocks.cronStop).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("logs timer errors, catches rejected notifications, and allows archive sweep disablement", async () => {
    const { createBackgroundTasks } = await import("../services/background-tasks.js");
    serviceMocks.heartbeatInstance.mockRejectedValueOnce(new Error("initial heartbeat failed"));
    serviceMocks.pruneStaleSilentEntries.mockRejectedValueOnce(new Error("prune failed"));
    serviceMocks.heartbeatInstance
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("heartbeat failed"));
    serviceMocks.notifyAgentEvent.mockRejectedValueOnce(new Error("notify failed"));
    const app = makeApp(0);
    const tasks = createBackgroundTasks(app, "srv_2");

    tasks.start();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(serviceMocks.sweepChatArchive).not.toHaveBeenCalled();
    expect(loggerMocks.error).toHaveBeenCalledWith({ err: expect.any(Error) }, "failed initial heartbeat");
    expect(loggerMocks.error).toHaveBeenCalledWith({ err: expect.any(Error) }, "failed to prune silent inbox rows");
    expect(loggerMocks.error).toHaveBeenCalledWith({ err: expect.any(Error) }, "failed to heartbeat presence");

    await tasks.stop();
  });

  it("allows tests to disable the periodic cron scheduler", async () => {
    const { createBackgroundTasks } = await import("../services/background-tasks.js");
    const tasks = createBackgroundTasks(makeApp(), "srv_3", { cronSchedulerEnabled: false });

    tasks.start();
    await vi.advanceTimersByTimeAsync(60_000);
    await tasks.stop();

    expect(serviceMocks.cronStart).not.toHaveBeenCalled();
    expect(serviceMocks.cronStop).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("runs the message-attachment retention sweep daily, separate from the hourly orphan sweep", async () => {
    const { createBackgroundTasks } = await import("../services/background-tasks.js");
    const app = makeApp(30, true);
    const tasks = createBackgroundTasks(app, "srv_4");

    tasks.start();
    // Initial run at start, carrying the deployment's delete-mode switch.
    expect(serviceMocks.sweepExpiredMessageAttachments).toHaveBeenCalledTimes(1);
    expect(serviceMocks.sweepExpiredMessageAttachments).toHaveBeenCalledWith(app.db, undefined, {
      deleteEnabled: true,
    });

    // Hourly-scale timers must not trigger the retention sweep.
    await vi.advanceTimersByTimeAsync(60 * 60 * 1_000);
    expect(serviceMocks.sweepExpiredMessageAttachments).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000);
    expect(serviceMocks.sweepExpiredMessageAttachments).toHaveBeenCalledTimes(2);

    await tasks.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("allows callers to disable automatic attachment-retention sweeps", async () => {
    const { createBackgroundTasks } = await import("../services/background-tasks.js");
    const tasks = createBackgroundTasks(makeApp(), "srv_5", { attachmentRetentionSweepEnabled: false });

    tasks.start();
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000);
    await tasks.stop();

    expect(serviceMocks.sweepExpiredMessageAttachments).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("runs the Context Tree IO evaluation tick by default", async () => {
    const { createBackgroundTasks } = await import("../services/background-tasks.js");
    const tasks = createBackgroundTasks(makeApp(), "srv_ct_io_default", { cronSchedulerEnabled: false });

    // Compare the call count across this test's own window: the assertion
    // must not depend on whether an earlier test in this file already
    // triggered the tick.
    const callsBefore = serviceMocks.evaluateContextTreeIoSessionEvents.mock.calls.length;

    tasks.start();
    await vi.advanceTimersByTimeAsync(30_000);
    await tasks.stop();

    expect(serviceMocks.evaluateContextTreeIoSessionEvents.mock.calls.length).toBeGreaterThan(callsBefore);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("allows callers to disable the Context Tree IO evaluation tick", async () => {
    const { createBackgroundTasks } = await import("../services/background-tasks.js");
    const tasks = createBackgroundTasks(makeApp(), "srv_ct_io_disabled", {
      cronSchedulerEnabled: false,
      contextTreeIoEvaluationEnabled: false,
    });

    // Compare the call count across this test's own window: the assertion
    // must not depend on whether an earlier test in this file already
    // triggered the tick.
    const callsBefore = serviceMocks.evaluateContextTreeIoSessionEvents.mock.calls.length;

    tasks.start();
    await vi.advanceTimersByTimeAsync(120_000);
    await tasks.stop();

    expect(serviceMocks.evaluateContextTreeIoSessionEvents.mock.calls.length).toBe(callsBefore);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("waits for an in-flight attachment-retention sweep before stopping", async () => {
    const { createBackgroundTasks } = await import("../services/background-tasks.js");
    let finishSweep = (): void => undefined;
    serviceMocks.sweepExpiredMessageAttachments.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishSweep = () =>
            resolve({ eligibleObjects: 0, eligibleBytes: 0, deleted: 0, reclaimedBytes: 0, batches: 0 });
        }),
    );
    const tasks = createBackgroundTasks(makeApp(), "srv_6");
    tasks.start();

    const stop = tasks.stop();
    const settlement = await Promise.race([
      stop.then(() => "stopped" as const),
      Promise.resolve()
        .then(() => Promise.resolve())
        .then(() => "sweep-pending" as const),
    ]);
    expect(settlement).toBe("sweep-pending");

    finishSweep();
    await stop;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("skips an overlapping interval tick while the previous run is still in flight", async () => {
    const { createBackgroundTasks } = await import("../services/background-tasks.js");
    let releaseFirstPrune = (): void => undefined;
    let pruneCalls = 0;
    serviceMocks.pruneStaleSilentEntries.mockImplementation(() => {
      pruneCalls += 1;
      if (pruneCalls === 1) {
        return new Promise((resolve) => {
          releaseFirstPrune = () => resolve({ ackedDeleted: 0, stalePendingDeleted: 0 });
        });
      }
      return Promise.resolve({ ackedDeleted: 0, stalePendingDeleted: 0 });
    });
    const app = makeApp(0);
    const tasks = createBackgroundTasks(app, "srv_overlap", { cronSchedulerEnabled: false });

    tasks.start();
    // A degraded dependency keeps the first prune running past the next
    // one-minute tick: the second tick must be skipped, not overlapped.
    await vi.advanceTimersByTimeAsync(120_000);
    expect(pruneCalls).toBe(1);

    releaseFirstPrune();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(pruneCalls).toBe(2);

    await tasks.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps the heartbeat on its own single-flight slot when cleanup stalls", async () => {
    const { createBackgroundTasks } = await import("../services/background-tasks.js");
    serviceMocks.cleanupStalePresence.mockImplementationOnce(() => new Promise(() => {}));
    const app = makeApp(0);
    const tasks = createBackgroundTasks(app, "srv_stalled_cleanup", { cronSchedulerEnabled: false });

    tasks.start();
    serviceMocks.heartbeatInstance.mockClear();

    // The first maintenance run hangs; the next tick's heartbeat must still run.
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.advanceTimersByTimeAsync(30_000);

    expect(serviceMocks.heartbeatInstance).toHaveBeenCalledTimes(2);
    expect(serviceMocks.cleanupStalePresence).toHaveBeenCalledTimes(1);
    expect(serviceMocks.cleanupStaleClients).not.toHaveBeenCalled();
    expect(serviceMocks.markStaleAgents).not.toHaveBeenCalled();

    await tasks.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});
