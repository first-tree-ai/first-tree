import type { Dirent } from "node:fs";
import { existsSync, lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Agent-private Local Context directories left behind by earlier First Tree
 * releases. First Tree no longer reads or writes them (the external
 * `context-tree` CLI is the only Context Tree implementation), but they may
 * still hold notes, so destructive commands keep warning before deleting them.
 */
export const LOCAL_CONTEXT_DIRNAME = "local-context";

export type LocalContextDataLoss = {
  agentName: string;
  path: string;
  storage: "active" | "parked";
};

function listWorkspaceLocalContexts(workspacesRoot: string, storage: "active" | "parked"): LocalContextDataLoss[] {
  if (!existsSync(workspacesRoot)) return [];
  let agents: Dirent[];
  try {
    agents = readdirSync(workspacesRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  return agents.flatMap((entry) => {
    if (!entry.isDirectory() || entry.isSymbolicLink()) return [];
    const path = join(workspacesRoot, entry.name, LOCAL_CONTEXT_DIRNAME);
    try {
      const local = lstatSync(path);
      return local.isDirectory() && !local.isSymbolicLink()
        ? [{ agentName: entry.name, path, storage } satisfies LocalContextDataLoss]
        : [];
    } catch {
      return [];
    }
  });
}

/** Enumerate leftover Local Context directories an explicit purge/reset would delete. */
export function listLocalContextDataLoss(options: { dataDir: string; home: string }): LocalContextDataLoss[] {
  const found = listWorkspaceLocalContexts(join(options.dataDir, "workspaces"), "active");
  const parkedRoot = join(options.home, "parked-clients");
  if (!existsSync(parkedRoot)) return found;
  let clients: Dirent[];
  try {
    clients = readdirSync(parkedRoot, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const client of clients) {
    if (!client.isDirectory() || client.isSymbolicLink()) continue;
    found.push(...listWorkspaceLocalContexts(join(parkedRoot, client.name, "data", "workspaces"), "parked"));
  }
  return found.sort((left, right) => left.path.localeCompare(right.path));
}

export function localContextDataLossForAgent(workspacesRoot: string, agentName: string): LocalContextDataLoss | null {
  return listWorkspaceLocalContexts(workspacesRoot, "active").find((entry) => entry.agentName === agentName) ?? null;
}
