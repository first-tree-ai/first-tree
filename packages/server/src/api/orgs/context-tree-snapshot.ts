import { contextTreeSnapshotSchema } from "@first-tree/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { createTimingCollector } from "../../observability/timing.js";
import { requireOrgMembership } from "../../scope/require-org.js";
import { summarizeContextTreeUsage } from "../../services/chat/sessions/events.js";
import { snapshotNodePaths, summarizeContextTreeInfluence } from "../../services/context-tree/influence.js";
import { buildContextTreeIoSummary } from "../../services/context-tree/io.js";
import {
  getOrgContextTreeRuntime,
  isOrgContextTreeBindingRuntimeCurrent,
} from "../../services/context-tree/settings.js";
import {
  type ContextTreeBinding,
  contextTreeSnapshotWindowDays,
  getContextTreeSnapshot,
  isGithubRemoteBinding,
} from "../../services/context-tree/snapshot.js";
import { findInstallationByOrg } from "../../services/scm/github/app-installations.js";
import {
  type ContextTreeInstallationTokenResult,
  mintContextTreeInstallationToken,
  resolveContextTreeRecoveryAction,
} from "../../services/scm/github/app-token.js";

const querySchema = z
  .object({
    window: z.enum(["1d", "7d", "30d"]).optional(),
  })
  .strict();

export async function orgContextTreeSnapshotRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { orgId: string } }>("/snapshot", async (request, reply) => {
    const timing = createTimingCollector();
    const query = timing.timeSync("parse_query", () => querySchema.parse(request.query));
    const scope = await timing.time("auth", () => requireOrgMembership(request, app.db));
    const reviewRuntime = await timing.time("context_tree_runtime", () =>
      getOrgContextTreeRuntime(app.db, scope.organizationId),
    );
    const binding: ContextTreeBinding = {
      ...(reviewRuntime.provider ? { provider: reviewRuntime.provider } : {}),
      ...(reviewRuntime.repo ? { repo: reviewRuntime.repo } : {}),
      ...(reviewRuntime.branch ? { branch: reviewRuntime.branch } : {}),
    };
    let mintResult: ContextTreeInstallationTokenResult | null = null;
    if (isGithubRemoteBinding(binding)) {
      mintResult = await timing.time("github_token", async () => {
        const installation = await findInstallationByOrg(app.db, scope.organizationId);
        return mintContextTreeInstallationToken(installation, app.config.oauth?.githubApp);
      });
    }
    const githubToken = mintResult?.ok ? mintResult.token : undefined;
    const window = query.window ?? "7d";
    const snapshot = await timing.time("snapshot_build", () =>
      getContextTreeSnapshot({ ...binding, githubToken }, window, {
        timing: timing.add,
        gitlabInstanceOrigin: reviewRuntime.gitlabConnection?.instanceOrigin,
        gitlabEgressAllowlist: app.config.gitlab?.egressAllowlist ?? [],
        gitlabExecutionGuard:
          reviewRuntime.provider === "gitlab"
            ? () => isOrgContextTreeBindingRuntimeCurrent(app.db, scope.organizationId, reviewRuntime)
            : undefined,
      }),
    );
    // Probe (only on the unavailable + GitHub-remote + minted path) whether the
    // App genuinely cannot read the repo. Keep the structured diagnosis for API
    // compatibility and observability; the Context tab routes recovery to chat.
    const recoveryAction = mintResult
      ? await timing.time("github_recovery", () => resolveContextTreeRecoveryAction(snapshot, binding, mintResult))
      : null;
    const usage = await timing.time("usage_summary", () =>
      summarizeContextTreeUsage(app.db, scope.organizationId, contextTreeSnapshotWindowDays(window), {
        humanAgentId: scope.humanAgentId,
        memberId: scope.memberId,
      }),
    );
    const windowDays = contextTreeSnapshotWindowDays(window);
    // Reads come from telemetry; writes are the snapshot's git-derived rows
    // reconciled against write telemetry for agent attribution (complete,
    // PR merges included, deduped). See buildContextTreeIoSummary.
    const io = await timing.time("io_summary", () =>
      buildContextTreeIoSummary(
        app.db,
        scope.organizationId,
        windowDays,
        snapshot.io.writes,
        {
          humanAgentId: scope.humanAgentId,
          memberId: scope.memberId,
        },
        { contextTreeBinding: binding, timing: timing.add },
      ),
    );
    // Influence reads `messages.metadata.contextDecision` in place — see
    // summarizeContextTreeInfluence for why it has no table of its own.
    const influence = await timing.time("influence_summary", () =>
      summarizeContextTreeInfluence(app.db, scope.organizationId, windowDays, {
        boundRepoUrl: binding?.repo ?? null,
        boundProvider: binding?.provider ?? null,
        gitlabInstanceOrigin: reviewRuntime.gitlabConnection?.instanceOrigin ?? null,
        knownNodePaths: snapshotNodePaths(snapshot.nodes),
        viewer: { humanAgentId: scope.humanAgentId, memberId: scope.memberId },
        timing: timing.add,
      }),
    );
    const response = timing.timeSync("schema_parse", () =>
      contextTreeSnapshotSchema.parse({ ...snapshot, recoveryAction, usage, io, influence }),
    );
    const totalMs = timing.elapsedMs();
    reply.header("Server-Timing", timing.serverTimingHeader());
    request.log[totalMs > 1500 || timing.records.some((record) => record.ms > 500) ? "warn" : "info"](
      {
        event: "context_tree_snapshot_timing",
        orgId: scope.organizationId,
        window,
        snapshotStatus: response.snapshotStatus,
        nodeCount: response.nodes.length,
        updateCount: response.updates.length,
        totalMs,
        timings: timing.records,
      },
      "context tree snapshot timing",
    );
    return response;
  });
}
