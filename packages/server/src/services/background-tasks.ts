import type { FastifyInstance } from "fastify";
import { createLogger } from "../observability/index.js";
import {
  backfillExternalAttachmentsToPostgres,
  sweepExpiredMessageAttachments,
  sweepOrphanAttachments,
} from "./attachment.js";
import * as inboxService from "./chat/inbox.js";
import { createCronScheduler } from "./chat/scheduled-jobs/scheduler.js";
import { sweepDecidedEvictedSessionEvents } from "./chat/sessions/session-events-sweep.js";
import * as chatArchiveService from "./chat/workspace/archive.js";
import { evaluateContextTreeIoSessionEvents } from "./context-tree/io.js";
import * as notificationService from "./notification.js";
import * as clientService from "./runtime/client.js";
import * as presenceService from "./runtime/presence.js";
import {
  createGithubPollDryRunState,
  GITHUB_POLL_DRY_RUN_DEFAULT_INTERVAL_MS,
  GITHUB_POLL_DRY_RUN_MIN_INTERVAL_MS,
  type GithubPollDryRunOptions,
  type GithubPollFetch,
  runGithubPollDryRunOnce,
} from "./scm/github/poll.js";
import { backfillSkillResourceBundles } from "./skill-bundle.js";

const log = createLogger("BackgroundTasks");

/** The 14-day message-attachment retention sweep runs once at startup and then every 24 hours — deliberately separate from the hourly orphan-sweep timer. */
const ATTACHMENT_RETENTION_SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1_000;
/**
 * Context Tree IO evaluation (PERF-031). Each tick drains a bounded slice of
 * undecided session events; the interval is short enough that a snapshot GET
 * sees a recent decision without ever doing the work itself.
 */
const CONTEXT_TREE_IO_EVALUATION_INTERVAL_MS = 30_000;

/**
 * Skip an interval firing while the previous run of the same tick is still in
 * flight: when a dependency degrades and one run outlives the interval, the
 * next tick must not start a second overlapping run (PERF-035).
 */
function singleFlight(run: () => Promise<void>): () => void {
  let inFlight = false;
  return () => {
    if (inFlight) return;
    inFlight = true;
    void run().finally(() => {
      inFlight = false;
    });
  };
}

export type BackgroundTasks = {
  start(): void;
  stop(): Promise<void>;
};

export type BackgroundTaskOptions = {
  cronSchedulerEnabled?: boolean;
  attachmentRetentionSweepEnabled?: boolean;
  /**
   * Enable the periodic Context Tree IO evaluation tick. Enabled by default
   * (production evaluates skips in the background). Test apps turn it off
   * because the tick writes to the database and would otherwise race
   * concurrency-sensitive tests for connections and lock order.
   */
  contextTreeIoEvaluationEnabled?: boolean;
  /** Observe-only GitHub polling; delivers nothing, logs what it would deliver. */
  githubPollDryRun?: GithubPollDryRunOptions;
};

export function createBackgroundTasks(
  app: FastifyInstance,
  instanceId: string,
  options: BackgroundTaskOptions = {},
): BackgroundTasks {
  let inboxTimer: ReturnType<typeof setInterval> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let archiveSweepTimer: ReturnType<typeof setInterval> | null = null;
  let attachmentSweepTimer: ReturnType<typeof setInterval> | null = null;
  let attachmentRetentionTimer: ReturnType<typeof setInterval> | null = null;
  let githubPollTimer: ReturnType<typeof setInterval> | null = null;
  let contextTreeIoEvalTimer: ReturnType<typeof setInterval> | null = null;
  // Fairness cursor for organization discovery; correctness never depends on
  // it (see `evaluateContextTreeIoSessionEvents`).
  let contextTreeIoOrganizationPageAfter: string | null = null;
  const attachmentRetentionRuns = new Set<Promise<void>>();
  const cronScheduler = options.cronSchedulerEnabled === false ? null : createCronScheduler(app);

  async function maintainAttachments(): Promise<void> {
    const legacyAttachments = await backfillExternalAttachmentsToPostgres(app.db, app.attachmentBlobStore);
    const legacySkills = await backfillSkillResourceBundles(app.db, app.attachmentBlobStore, {
      maxOrganizationAttachments: app.config.attachments.organizationObjectQuota,
    });
    const sweep = await sweepOrphanAttachments(app.db, app.attachmentBlobStore);
    if (legacyAttachments.migrated > 0 || legacySkills.migrated > 0 || sweep.deleted > 0) {
      log.info({ legacyAttachments, legacySkills, sweep }, "attachment maintenance completed");
    }
  }

  function startAttachmentRetentionSweep(): void {
    if (attachmentRetentionRuns.size > 0) return;
    const run = sweepExpiredMessageAttachments(app.db, app.attachmentBlobStore, {
      deleteEnabled: app.config.attachments.retention?.deleteEnabled ?? false,
    })
      .then(() => undefined)
      .catch((err) => {
        log.error({ err }, "attachment retention sweep failed");
      });
    attachmentRetentionRuns.add(run);
    void run.finally(() => {
      attachmentRetentionRuns.delete(run);
    });
  }

  return {
    start() {
      inboxTimer = setInterval(
        singleFlight(async () => {
          try {
            const pruned = await inboxService.pruneStaleSilentEntries(app.db);
            if (pruned.ackedDeleted > 0 || pruned.stalePendingDeleted > 0) {
              log.debug(
                { ackedDeleted: pruned.ackedDeleted, stalePendingDeleted: pruned.stalePendingDeleted },
                "pruned silent inbox rows",
              );
            }
          } catch (err) {
            log.error({ err }, "failed to prune silent inbox rows");
          }
        }),
        60_000,
      );

      // Liveness and maintenance keep separate single-flight slots: peers read
      // last_heartbeat to decide whether this instance still owns live routes,
      // so a stalled cleanup must never suppress a later heartbeat (PERF-035).
      const heartbeatTick = singleFlight(async () => {
        try {
          await presenceService.heartbeatInstance(app.db, instanceId);
        } catch (err) {
          log.error({ err }, "failed to heartbeat presence");
        }
      });
      const maintenanceTick = singleFlight(async () => {
        try {
          const staleSeconds = app.config.runtime.presenceCleanupSeconds;
          await presenceService.cleanupStalePresence(app.db, staleSeconds);
          await clientService.cleanupStaleClients(app.db, staleSeconds);
          const staleAgents = await presenceService.markStaleAgents(app.db, staleSeconds);
          if (staleAgents.length > 0) {
            log.info({ count: staleAgents.length, agentIds: staleAgents }, "marked agents as stale");
            for (const agentId of staleAgents) {
              notificationService.notifyAgentEvent(app.db, agentId, "agent_stale", "medium").catch(() => {});
            }
          }
        } catch (err) {
          log.error({ err }, "failed to cleanup stale presence");
        }
      });
      heartbeatTimer = setInterval(() => {
        heartbeatTick();
        maintenanceTick();
      }, 30_000);

      const archiveSweepSeconds = app.config.runtime.archiveSweepIntervalSeconds;
      if (archiveSweepSeconds > 0) {
        archiveSweepTimer = setInterval(
          singleFlight(async () => {
            try {
              const stats = await chatArchiveService.sweepChatArchive(app.db, {
                mappedIdleSeconds: app.config.runtime.archiveMappedIdleSeconds,
              });
              if (stats.mappedRowsArchived > 0 || stats.unmappedRowsArchived > 0) {
                log.info(stats, "chat auto-archive sweep flipped rows to archived");
              }
            } catch (err) {
              log.error({ err }, "chat auto-archive sweep failed");
            }
          }),
          archiveSweepSeconds * 1000,
        );
      }

      attachmentSweepTimer = setInterval(
        singleFlight(async () => {
          try {
            await maintainAttachments();
          } catch (err) {
            log.error({ err }, "attachment maintenance failed");
          }
        }),
        60 * 60 * 1000,
      );

      if (options.attachmentRetentionSweepEnabled !== false) {
        attachmentRetentionTimer = setInterval(startAttachmentRetentionSweep, ATTACHMENT_RETENTION_SWEEP_INTERVAL_MS);
        startAttachmentRetentionSweep();
      }

      const pollDryRun = options.githubPollDryRun;
      if (pollDryRun && pollDryRun.targets.length > 0) {
        const state = createGithubPollDryRunState();
        const intervalMs = Math.max(
          pollDryRun.intervalMs ?? GITHUB_POLL_DRY_RUN_DEFAULT_INTERVAL_MS,
          GITHUB_POLL_DRY_RUN_MIN_INTERVAL_MS,
        );
        const pollFetch = pollDryRun.fetch ?? (globalThis.fetch as unknown as GithubPollFetch);
        log.info({ repositories: pollDryRun.targets.length, intervalMs }, "github poll dry run enabled");
        githubPollTimer = setInterval(
          singleFlight(() =>
            runGithubPollDryRunOnce({
              targets: pollDryRun.targets,
              state,
              fetch: pollFetch,
              token: pollDryRun.token ?? null,
            }).then(() => undefined),
          ),
          intervalMs,
        );
      }

      cronScheduler?.start();

      // PERF-031: snapshot GETs are read-only, so Context Tree IO decisions
      // (including permanent skips) land here instead. Bounded per tick:
      // `evaluateContextTreeIoSessionEvents` returns at its row/org/batch
      // limits and the next tick resumes from the same durable state.
      if (options.contextTreeIoEvaluationEnabled !== false) {
        contextTreeIoEvalTimer = setInterval(
          singleFlight(async () => {
            try {
              const evaluated = await evaluateContextTreeIoSessionEvents(app.db, {
                organizationPageAfter: contextTreeIoOrganizationPageAfter,
              });
              contextTreeIoOrganizationPageAfter = evaluated.nextOrganizationPageAfter;
              if (evaluated.evaluatedEvents > 0) {
                log.info({ evaluated }, "context tree IO evaluation drained session events");
              }
            } catch (err) {
              log.error({ err }, "context tree IO evaluation failed");
            }
            try {
              const swept = await sweepDecidedEvictedSessionEvents(app.db);
              if (swept.deletedEvents > 0 || swept.prunedEvents > 0 || swept.prunedSkips > 0) {
                log.info({ swept }, "context tree IO evicted-session sweep removed session events");
              }
            } catch (err) {
              log.error({ err }, "context tree IO evicted-session sweep failed");
            }
          }),
          CONTEXT_TREE_IO_EVALUATION_INTERVAL_MS,
        );
      }

      presenceService.heartbeatInstance(app.db, instanceId).catch((err) => {
        log.error({ err }, "failed initial heartbeat");
      });
      sweepOrphanAttachments(app.db, app.attachmentBlobStore).catch((err) => {
        log.error({ err }, "initial orphan attachment sweep failed");
      });
    },

    async stop() {
      await cronScheduler?.stop();
      if (inboxTimer) {
        clearInterval(inboxTimer);
        inboxTimer = null;
      }
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      if (archiveSweepTimer) {
        clearInterval(archiveSweepTimer);
        archiveSweepTimer = null;
      }
      if (attachmentSweepTimer) {
        clearInterval(attachmentSweepTimer);
        attachmentSweepTimer = null;
      }
      if (attachmentRetentionTimer) {
        clearInterval(attachmentRetentionTimer);
        attachmentRetentionTimer = null;
      }
      if (githubPollTimer) {
        clearInterval(githubPollTimer);
        githubPollTimer = null;
      }
      if (contextTreeIoEvalTimer) {
        clearInterval(contextTreeIoEvalTimer);
        contextTreeIoEvalTimer = null;
      }
      await Promise.allSettled([...attachmentRetentionRuns]);
    },
  };
}
