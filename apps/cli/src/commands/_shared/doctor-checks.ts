import { FirstTreeHubSDK, probeCapabilities } from "@first-tree/client";
import {
  clientConfigSchema,
  defaultDataDir,
  defaultHome,
  initConfig,
  readContextTreeRepositorySetting,
  resetConfig,
  resetConfigMeta,
} from "@first-tree/shared/config";
import { accessTokenForOrigin } from "../../core/access-token.js";
import type { CheckResult } from "../../core/doctor.js";
import {
  CLI_USER_AGENT,
  checkAgentConfigs,
  checkBackgroundService,
  checkClientConfig,
  checkDaemonRuntimeOwnership,
  checkNodeVersion,
  checkServerReachable,
  checkWebSocket,
  inspectContextTreeCli,
  listLocalContextDataLoss,
  reconcileAgentConfigs,
  resolveContextTreeCli,
  resolveServerUrl,
  runtimeProviderChecks,
} from "../../core/index.js";

/**
 * Runtime-provider readiness: a resolve-only capability detection per built-in
 * provider, rendered one CheckResult per provider. Detection only locates each
 * provider's executable and checks platform support — it never launches the
 * provider, checks authentication, or makes model calls, so it stays cheap;
 * provider credentials are validated on the first real provider turn.
 * Detection failures are captured per-provider (never thrown), so this never
 * rejects.
 */
export async function checkRuntimeProviders(): Promise<CheckResult[]> {
  return runtimeProviderChecks(await probeCapabilities());
}

/**
 * Context Tree readiness. The packaged `context-tree` CLI is the only Context
 * Tree implementation, so it and the shim every installed Skill runs must be
 * present whether or not `context_tree.repository` pins a machine-wide tree.
 */
export async function checkContextTreeCli(): Promise<CheckResult> {
  const { raw, repository } = readContextTreeRepositorySetting();
  if (raw !== null && !repository) {
    return {
      label: "Context Tree CLI",
      ok: false,
      detail: `context_tree.repository value ${JSON.stringify(raw)} is unusable`,
    };
  }
  if (!resolveContextTreeCli()) {
    return {
      label: "Context Tree CLI",
      ok: false,
      detail: "@first-tree-ai/context-tree is not installed beside this CLI",
    };
  }
  // Inspected, not spawned: the version comes from the packaged manifest, and the
  // shim is what every installed Skill runs. `login` and session start write it.
  const cli = inspectContextTreeCli();
  const target = repository ?? "Team Context Tree binding per Agent";
  if (!cli.shimPresent) {
    return {
      label: "Context Tree CLI",
      ok: false,
      detail: `${target}: context-tree shim missing at ${cli.shimPath}; run login again`,
    };
  }
  return {
    label: "Context Tree CLI",
    ok: true,
    detail: `${target} (context-tree ${cli.version ?? "unknown"})`,
  };
}

/**
 * Agent-private Local Context from earlier releases. First Tree no longer reads
 * or writes it; the check only surfaces leftover directories so their notes can
 * be moved into a Context Tree before a purge deletes them.
 */
export function checkLocalContexts(): CheckResult {
  const contexts = listLocalContextDataLoss({ dataDir: defaultDataDir(), home: defaultHome() });
  if (contexts.length === 0) {
    return { label: "Local Context", ok: true, detail: "no leftover Agent Local Context directories" };
  }
  const names = contexts.map((context) => context.agentName).join(", ");
  return {
    label: "Local Context",
    ok: true,
    detail:
      `${contexts.length} leftover director${contexts.length === 1 ? "y" : "ies"} (${names}) no longer used; ` +
      "move their notes into a Context Tree (the context-tree-migrate Skill converts old-format trees)",
  };
}

/**
 * Daemon-side readiness checks. Shared by `daemon doctor` (which renders
 * exactly this list) and the top-level `doctor` (which will append cross-
 * subsystem checks once more package-specific checks are wired through). Keeping
 * the check list in one place means a regression / new check only gets
 * authored once.
 *
 * Returns the same shape `printResults` expects so callers can render it
 * directly, or splice it into a larger array before rendering.
 */
export async function runDaemonChecks(): Promise<CheckResult[]> {
  // The "Agents" line cross-references local aliases against the server's
  // pinned-agent set, filtered to THIS client.id (so the verdict matches
  // what R-RUN will accept). Without a configured server URL we can't talk
  // to anything; fall back to the legacy local-only count.
  let agentCheck: CheckResult;
  try {
    const serverUrl = resolveServerUrl();
    const cfg = await initConfig({ schema: clientConfigSchema, role: "client" });
    const sdk = new FirstTreeHubSDK({
      serverUrl,
      getAccessToken: (opts) => accessTokenForOrigin(serverUrl, opts),
      userAgent: CLI_USER_AGENT,
    });
    agentCheck = await reconcileAgentConfigs({
      clientId: cfg.client.id,
      listPinnedAgents: () => sdk.listMyAgents(),
    });
  } catch {
    agentCheck = checkAgentConfigs();
  } finally {
    // Doctor is read-only; release the singleton so subsequent commands
    // re-resolve config cleanly.
    resetConfig();
    resetConfigMeta();
  }

  return [
    checkNodeVersion(),
    checkClientConfig(),
    await checkServerReachable(),
    agentCheck,
    await checkWebSocket(),
    checkBackgroundService(),
    checkDaemonRuntimeOwnership(),
    checkLocalContexts(),
    await checkContextTreeCli(),
    ...(await checkRuntimeProviders()),
  ];
}
