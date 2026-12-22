import { AsyncLocalStorage } from "node:async_hooks";
import { realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { agentContextTreeInfoSchema, contextTreeActiveBindingSchema, type RuntimeProvider } from "@first-tree/shared";
import {
  normalizeContextTreeRef,
  normalizeContextTreeRepository,
  readContextTreeRepository,
} from "@first-tree/shared/config";
import type { FirstTreeHubSDK } from "../cloud/sdk.js";
import type { HandlerConfig } from "./handler.js";
import { ensureTrustedChildDirectory, ensureTrustedWorkspaceRoot } from "./trusted-workspace-paths.js";
import { acquireWorkspaceFileLock } from "./workspace-file-lock.js";
import {
  AGENT_RUNTIME_STATE_DIRNAME,
  CONTEXT_SOURCE_LOCK_FILENAME,
  CONTEXT_SOURCE_LOCK_REL,
} from "./workspace-manifest.js";

const SOURCE_PUBLICATION_LOCK_TIMEOUT_MS = 10_000;

export { CONTEXT_SOURCE_LOCK_REL };

export type ContextSourceKind = "none" | "external";

/**
 * Runtime providers the external `context-tree` CLI can install Skills for.
 *
 * The packaged `context-tree-*` Skills are copied into the workspace Skill roots
 * Claude Code (`.claude/skills`) and Codex (`.agents/skills`) read. Other
 * providers get no Context Tree Skills and no tree briefing.
 */
const EXTERNAL_INSTALLER_PROVIDERS = new Set<RuntimeProvider>(["claude-code", "claude-code-tui", "codex"]);

/**
 * Narrow `external` to the providers whose Skill roots receive the packaged
 * `context-tree-*` Skills; everything else runs without a Context Tree.
 *
 * Skill projection, briefing rendering, and admission MUST all derive the kind
 * through this function. The briefing is compared byte-for-byte during admission
 * and the projection is verified against the same active Skill set, so a
 * disagreement makes a workspace reject the very state it just published.
 */
export function effectiveContextSourceKind(kind: ContextSourceKind, provider: RuntimeProvider): ContextSourceKind {
  if (kind !== "external") return kind;
  return EXTERNAL_INSTALLER_PROVIDERS.has(provider) ? "external" : "none";
}

/**
 * Why an Agent runs without a Context Tree. `unsupported` is a Team binding the
 * `context-tree` CLI cannot connect (it accepts GitHub OWNER/REPO sources only).
 */
export type ContextSourceNoneReason = "unknown" | "invalid" | "unbound" | "unsupported";

/**
 * The Context Tree source for one Agent workspace.
 *
 * The `@first-tree-ai/context-tree` CLI and its `context-tree-*` Skills are the
 * only Context Tree implementation: First Tree declares a GitHub OWNER/REPO (and
 * optionally a branch) per workspace, and the CLI owns the checkout under
 * `~/.context-tree/trees/` and resolves it per project.
 *
 * `ref` is the Team binding's branch; null means `context_tree.ref`, or the
 * repository's default branch when that is unset too.
 */
export type ContextSource =
  | { kind: "none"; reason: ContextSourceNoneReason }
  | { kind: "external"; repository: string; ref: string | null };

export type ContextTreeCoordinates = {
  kind?: ContextSourceKind;
  path: string | null;
  repoUrl: string | null;
  branch: string | null;
  /**
   * GitHub OWNER/REPO when connected through the context-tree CLI, null otherwise.
   *
   * It travels with the coordinates rather than being re-read from config at
   * render time because the briefing is compared byte-for-byte during admission:
   * both the expected and the published briefing must derive it identically.
   */
  repository?: string | null;
  /** Branch the Team binding pins; null falls back to `context_tree.ref` / the default branch. */
  ref?: string | null;
  /** Why `kind: "none"` has no tree; see {@link isAuthoritativeNone}. */
  noneReason?: ContextSourceNoneReason;
};

/**
 * True when `none` is a known answer (the Agent has no Team binding, or one the
 * context-tree CLI cannot connect) rather than a failure to find out. A known
 * `none` may replace an existing projection; an unknown one must preserve it.
 */
export function isAuthoritativeNone(reason: ContextSourceNoneReason | undefined): boolean {
  return reason === "unbound" || reason === "unsupported";
}

export function contextSourceKey(source: ContextSource): string {
  if (source.kind === "external") return `external\0${source.repository}\0${source.ref ?? ""}`;
  return "none";
}

/**
 * Immutable Context-source capture taken at a provider-admission boundary.
 * The handler factory that wins the boundary builds from this exact snapshot;
 * a later source change can never mutate an already-captured admission.
 */
export type ContextSourceAdmissionSnapshot = Readonly<{
  source: ContextSource;
  sourceKey: string;
}>;

export function captureContextSourceAdmission(source: ContextSource): ContextSourceAdmissionSnapshot {
  const captured: ContextSource =
    source.kind === "external"
      ? Object.freeze({ kind: "external", repository: source.repository, ref: source.ref })
      : Object.freeze({ kind: "none", reason: source.reason });
  return Object.freeze({ source: captured, sourceKey: contextSourceKey(captured) });
}

export type RemoteGitAttribution = {
  contextTreePath: string | null;
  contextTreeRepoUrl: string | null;
};

const sourcePublicationHeld = new AsyncLocalStorage<Set<string>>();
const sourcePublicationTails = new Map<string, Promise<void>>();

let sourcePublicationTestHook: ((workspace: string) => Promise<void>) | undefined;

/**
 * Test-only seam. Invoked after the synchronous projection-entry fence and
 * before the source-publication lock is acquired, so a Remote publisher can
 * finish while a stale Local session is still between resolve and publish.
 */
export function setSourcePublicationTestHook(hook: ((workspace: string) => Promise<void>) | null): void {
  sourcePublicationTestHook = hook ?? undefined;
}

export function runSourcePublicationTestHook(workspace: string): void | Promise<void> {
  return sourcePublicationTestHook?.(workspace);
}

function sourcePublicationKey(workspaceRoot: string): string {
  try {
    return realpathSync(resolve(workspaceRoot));
  } catch {
    return resolve(workspaceRoot);
  }
}

/**
 * Workspace-scoped exclusive lock for context-source publication.
 *
 * Protects runtime metadata only: latch, Managed Skill projection, manifest,
 * identity, briefing, and sentinel. It is not a Local Context content lock.
 * Same-process re-entry is allowed so observation and full publication can
 * share one held lock. Callers that also take `managed-skills.lock` must
 * acquire this lock first.
 */
export async function withSourcePublicationLock<T>(workspaceRoot: string, fn: () => Promise<T>): Promise<T> {
  const trustedWorkspaceRoot = ensureTrustedWorkspaceRoot(workspaceRoot);
  const key = sourcePublicationKey(trustedWorkspaceRoot);
  const held = sourcePublicationHeld.getStore();
  if (held?.has(key)) return fn();

  const previous = sourcePublicationTails.get(key) ?? Promise.resolve();
  let releaseTail = (): void => {};
  const current = new Promise<void>((resolveTail) => {
    releaseTail = resolveTail;
  });
  const tail = previous.then(() => current);
  sourcePublicationTails.set(key, tail);
  await previous;
  try {
    const runtimeDir = ensureTrustedChildDirectory(
      trustedWorkspaceRoot,
      AGENT_RUNTIME_STATE_DIRNAME,
      "Context source runtime directory",
    );
    const lockPath = join(runtimeDir, CONTEXT_SOURCE_LOCK_FILENAME);
    const lock = await acquireWorkspaceFileLock(lockPath, { timeoutMs: SOURCE_PUBLICATION_LOCK_TIMEOUT_MS });
    const nextHeld = new Set(held);
    nextHeld.add(key);
    try {
      return await sourcePublicationHeld.run(nextHeld, fn);
    } finally {
      await lock.release();
    }
  } finally {
    releaseTail();
    if (sourcePublicationTails.get(key) === tail) {
      sourcePublicationTails.delete(key);
    }
  }
}

/**
 * Parse an Agent-scoped Context Tree info payload. Missing `bindingState`,
 * schema failure, and state/repo/branch/provider conflicts all fail closed as
 * `unknown`.
 */
export function classifyAgentContextTreeInfo(config: unknown): {
  status: "bound" | "unbound" | "invalid" | "unknown";
  repoUrl: string | null;
  branch: string | null;
} {
  const parsed = agentContextTreeInfoSchema.safeParse(config);
  if (!parsed.success) {
    return { status: "unknown", repoUrl: null, branch: null };
  }

  if (parsed.data.bindingState === "invalid") {
    return { status: "invalid", repoUrl: null, branch: null };
  }

  if (parsed.data.bindingState === "unbound") {
    return { status: "unbound", repoUrl: null, branch: parsed.data.branch };
  }

  const binding = contextTreeActiveBindingSchema.safeParse({
    repo: parsed.data.repo,
    branch: parsed.data.branch,
    ...(parsed.data.provider ? { provider: parsed.data.provider } : {}),
  });
  if (!binding.success) {
    return { status: "unknown", repoUrl: null, branch: null };
  }
  return { status: "bound", repoUrl: binding.data.repo, branch: binding.data.branch };
}

export async function resolveAgentContextSource(
  sdk: FirstTreeHubSDK,
  workspaceRoot: string,
  log: (msg: string) => void,
): Promise<ContextSource> {
  // AgentSlot resolves before provider preparation acquires the home. Create
  // only the immediate workspace directory here, under a trusted real parent;
  // a symlink/non-directory root remains a hard fail-closed error.
  ensureTrustedWorkspaceRoot(workspaceRoot);

  // A machine-wide `context_tree.repository` wins outright, before the server
  // binding is even fetched: the operator has pointed every Agent on this
  // machine at one tree.
  const configuredRepository = readContextTreeRepository();
  if (configuredRepository) {
    log(`Context source: context-tree CLI for ${configuredRepository} (context_tree.repository)`);
    return { kind: "external", repository: configuredRepository, ref: null };
  }

  let classified: ReturnType<typeof classifyAgentContextTreeInfo>;
  try {
    classified = classifyAgentContextTreeInfo(await sdk.getAgentContextTreeConfig());
  } catch {
    log("Context source unresolved: failed to fetch agent Context Tree config");
    return { kind: "none", reason: "unknown" };
  }

  if (classified.status === "unknown") {
    log("Context source unresolved: missing, conflicting, or unreadable bindingState");
    return { kind: "none", reason: "unknown" };
  }
  if (classified.status === "invalid") {
    log("Context source unresolved: server reported an invalid Context Tree binding");
    return { kind: "none", reason: "invalid" };
  }
  if (classified.status === "unbound") {
    return { kind: "none", reason: "unbound" };
  }
  if (!classified.repoUrl || !classified.branch) {
    log("Context source unresolved: bound response omitted the repository or an explicit branch");
    return { kind: "none", reason: "unknown" };
  }
  // The Team binding names a Git URL; the context-tree CLI takes GitHub OWNER/REPO.
  const repository = normalizeContextTreeRepository(classified.repoUrl);
  const ref = normalizeContextTreeRef(classified.branch);
  if (!repository || !ref) {
    log(`Context source unsupported: the context-tree CLI cannot connect ${classified.repoUrl}@${classified.branch}`);
    return { kind: "none", reason: "unsupported" };
  }
  log(`Context source: context-tree CLI for ${repository}@${ref} (Team binding)`);
  return { kind: "external", repository, ref };
}

export function applyContextSourceToHandlerConfig(config: HandlerConfig, source: ContextSource): HandlerConfig {
  config.contextSourceKind = source.kind;
  config.contextTreeRepository = source.kind === "external" ? source.repository : null;
  config.contextTreeRef = source.kind === "external" ? source.ref : null;
  // The context-tree CLI owns its own checkout under `~/.context-tree/trees/`
  // and resolves it per project, so First Tree projects no Tree path.
  config.contextTreePath = null;
  config.contextTreeRepoUrl = null;
  config.contextTreeBranch = null;
  return config;
}

export function contextSourceFromHandlerConfig(config: HandlerConfig): ContextSource {
  if (config.contextSourceKind !== "external") return { kind: "none", reason: "unknown" };
  const repository =
    typeof config.contextTreeRepository === "string" && config.contextTreeRepository.length > 0
      ? config.contextTreeRepository
      : null;
  if (!repository) return { kind: "none", reason: "unknown" };
  const ref =
    typeof config.contextTreeRef === "string" && config.contextTreeRef.length > 0 ? config.contextTreeRef : null;
  return { kind: "external", repository, ref };
}

export function preparationCoordinatesFromSource(source: ContextSource): ContextTreeCoordinates {
  if (source.kind === "external") {
    return {
      kind: "external",
      path: null,
      repoUrl: null,
      branch: null,
      repository: source.repository,
      ref: source.ref,
    };
  }
  return { kind: "none", path: null, repoUrl: null, branch: null, noneReason: source.reason };
}

/**
 * Tool-call file attribution against a First Tree-managed tree checkout. The
 * context-tree CLI owns the checkout now, so there is none to attribute against.
 */
export function remoteGitAttributionFromSource(_source: ContextSource): RemoteGitAttribution {
  return { contextTreePath: null, contextTreeRepoUrl: null };
}

export function requireSlotAgentName(config: HandlerConfig): string {
  if (typeof config.agentName !== "string" || config.agentName.length === 0) {
    throw new Error(
      "handler config is missing AgentSlot config.name; refusing to infer agentName from displayName or workspace path",
    );
  }
  return config.agentName;
}
