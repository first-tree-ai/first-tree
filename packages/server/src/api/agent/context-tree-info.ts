import type { FastifyInstance } from "fastify";
import { requireAgent } from "../../middleware/require-identity.js";
import { getOrgContextTreeRuntime } from "../../services/context-tree/settings.js";

export async function agentContextTreeInfoRoutes(app: FastifyInstance): Promise<void> {
  /**
   * Class D — `/api/v1/agent/context-tree/info`. Returns the Context Tree
   * binding for the authenticated runtime agent's organization.
   */
  app.get("/context-tree/info", async (request) => {
    const identity = requireAgent(request);
    const runtime = await getOrgContextTreeRuntime(app.db, identity.organizationId);
    return {
      bindingState: runtime.bindingState,
      provider: runtime.provider,
      repo: runtime.repo,
      branch: runtime.branch,
      providerMatchesRepository: runtime.providerMatchesRepository,
      gitlabConnection:
        runtime.provider === "gitlab" && runtime.gitlabConnection
          ? {
              id: runtime.gitlabConnection.id,
              instanceOrigin: runtime.gitlabConnection.instanceOrigin,
            }
          : null,
    };
  });
}
