import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FirstTreeHubSDK } from "@first-tree/client";
import type { ClientCapabilities, RuntimeProvider, SkillDescriptor } from "@first-tree/shared";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { cliFetch } from "./cli-fetch.js";
import { assertBoundCredentialOrigin, type BoundCredential } from "./credential-origin.js";
import { CLI_USER_AGENT } from "./version.js";

type LogFn = (level: "info" | "warn", msg: string) => void;

const STARTUP_FETCH_TIMEOUT_MS = 15_000;

type AuthoritativePinnedAgent = {
  agentId: string;
  clientId: string;
  runtimeProvider: RuntimeProvider;
  status?: string;
};

export type PinnedAgentRuntimeRecord = AuthoritativePinnedAgent;

export async function listPinnedAgents(opts: {
  serverUrl: string;
  credential: BoundCredential;
}): Promise<PinnedAgentRuntimeRecord[]> {
  // The destination is known here, so the pair is checked before the request:
  // a credential minted for another origin never leaves the process (SEC-023).
  assertBoundCredentialOrigin(opts.serverUrl, opts.credential);
  const res = await cliFetch(`${opts.serverUrl}/api/v1/me/pinned-agents`, {
    // PERF-046: startup is on the user's boot path — never let a stalled hub
    // hang the daemon instead of falling back to local YAML.
    signal: AbortSignal.timeout(STARTUP_FETCH_TIMEOUT_MS),
    headers: { Authorization: `Bearer ${opts.credential.token}` },
  });
  if (!res.ok) {
    throw new Error(`server returned ${res.status} on /me/pinned-agents`);
  }
  return (await res.json()) as PinnedAgentRuntimeRecord[];
}

/**
 * Pre-flight reconciliation called before the agents loop spawns. Pulls
 * authoritative `runtime_provider` for every non-deleted agent the calling
 * user owns and rewrites any local `agent.yaml` whose `runtime` field
 * disagrees. Suspended agents stay in this ownership list so their local
 * footprint is preserved while disabled. Best-effort: a transient server failure
 * logs and falls back to the local YAML value (the in-band repair path catches
 * any remaining drift on first bind).
 */
export async function reconcileLocalRuntimeProviders(opts: {
  serverUrl: string;
  credential: BoundCredential;
  agentsDir: string;
  log?: LogFn;
}): Promise<void> {
  const items = await listPinnedAgents(opts);
  const byAgentId = new Map(items.map((it) => [it.agentId, it]));

  if (!existsSync(opts.agentsDir)) return;
  const subdirs = readdirSync(opts.agentsDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  for (const subdir of subdirs) {
    const yamlPath = join(opts.agentsDir, subdir.name, "agent.yaml");
    if (!existsSync(yamlPath)) continue;
    let parsed: { agentId?: string; runtime?: string } & Record<string, unknown>;
    try {
      const raw = readFileSync(yamlPath, "utf-8");
      parsed = parseYaml(raw) ?? {};
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      opts.log?.("warn", `agent ${subdir.name}: cannot parse yaml — ${msg}`);
      continue;
    }
    if (!parsed.agentId) continue;
    const auth = byAgentId.get(parsed.agentId);
    if (!auth) continue;
    if (parsed.runtime === auth.runtimeProvider) continue;

    const next = { ...parsed, runtime: auth.runtimeProvider };
    try {
      writeFileSync(yamlPath, stringifyYaml(next), { mode: 0o600 });
      opts.log?.(
        "info",
        `agent ${parsed.agentId}: yaml runtime "${parsed.runtime ?? "(unset)"}" → "${auth.runtimeProvider}" (server authoritative)`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      opts.log?.("warn", `agent ${parsed.agentId}: failed to rewrite yaml — ${msg}`);
    }
  }
}

/**
 * Member-scoped capabilities upload. Server stores the snapshot under
 * `clients.metadata.capabilities`. Uses the SDK retry/timeout layer because
 * this runs on the daemon's background path where transient socket/DNS failures
 * should converge silently instead of surfacing as one-shot `fetch failed`
 * warnings. Best-effort: terminal failure still does not block client startup
 * since capabilities only matter for UI / admin checks.
 */
export async function uploadClientCapabilities(opts: {
  serverUrl: string;
  credential: BoundCredential;
  clientId: string;
  capabilities: ClientCapabilities;
}): Promise<void> {
  const sdk = new FirstTreeHubSDK({
    serverUrl: opts.serverUrl,
    getAccessToken: () => {
      assertBoundCredentialOrigin(opts.serverUrl, opts.credential);
      return opts.credential.token;
    },
    userAgent: CLI_USER_AGENT,
  });
  await sdk.updateCapabilities(opts.clientId, opts.capabilities);
}

/**
 * Replace the agent's slash-command skill list on the server. Called once per
 * managed agent during daemon startup (and on subsequent restarts) after
 * the local SKILL.md scan. Snapshot semantics: server overwrites the row
 * with the payload in full, so callers should always upload the complete
 * scan output, not a diff. Best-effort: a transient failure logs and moves
 * on; agents still bind, and a subsequent restart retries.
 */
export async function uploadAgentSkills(opts: {
  serverUrl: string;
  credential: BoundCredential;
  agentId: string;
  skills: SkillDescriptor[];
}): Promise<void> {
  // Bound at load time and checked here, so the origin is the one the token was
  // minted for rather than whatever the store says now (SEC-023).
  assertBoundCredentialOrigin(opts.serverUrl, opts.credential);
  const res = await cliFetch(`${opts.serverUrl}/api/v1/agents/${encodeURIComponent(opts.agentId)}/skills`, {
    method: "PATCH",
    signal: AbortSignal.timeout(STARTUP_FETCH_TIMEOUT_MS),
    headers: {
      Authorization: `Bearer ${opts.credential.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ skills: opts.skills }),
  });
  if (!res.ok) {
    throw new Error(`server returned ${res.status} on PATCH /agents/${opts.agentId}/skills`);
  }
}
