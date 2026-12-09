import { z } from "zod";
import { logLevelSchema } from "../observability/logger-core.js";
import { UPDATE_POLICIES, UPDATE_POLICY_DEFAULT } from "./phase.js";
import { resolveConfigReadonly } from "./resolver.js";
import { defineConfig, field } from "./schema.js";
import { getConfig } from "./singleton.js";
import type { InferConfig } from "./types.js";

export const updatePolicySchema = z.enum(UPDATE_POLICIES);

/**
 * A GitHub OWNER/REPO this machine may delegate its Context Tree to.
 *
 * The owner segment follows GitHub's own rule — alphanumeric and hyphens, no
 * leading or trailing hyphen, at most 39 characters — and the repository segment
 * starts alphanumeric. It deliberately matches what the
 * `@first-tree-ai/context-tree` CLI accepts: setting this key overrides every
 * Agent's Team Context Tree binding on this machine, so a value the CLI can never
 * connect to would replace a working tree with nothing.
 */
export const CONTEXT_TREE_REPOSITORY_PATTERN =
  /^[A-Za-z\d](?:[A-Za-z\d-]{0,37}[A-Za-z\d])?\/[A-Za-z\d][A-Za-z\d._-]{0,99}$/;

function hasWhitespaceOrControl(value: string): boolean {
  return [...value].some((character) => {
    const code = character.codePointAt(0);
    return (
      /\s/u.test(character) ||
      (code !== undefined && (code <= 0x1f || code === 0x7f || code === 0x2028 || code === 0x2029))
    );
  });
}

/** Canonical OWNER/REPO for the external CLI, or null when no identity-preserving form exists. */
export function normalizeContextTreeRepository(value: string): string | null {
  let repository = value.trim();
  repository = repository.replace(
    /^(?:git@github\.com:|ssh:\/\/git@github\.com\/|https?:\/\/github\.com\/|github\.com\/)/iu,
    "",
  );
  repository = repository.replace(/\/$/u, "").replace(/\.git$/iu, "");
  if (hasWhitespaceOrControl(repository) || /\.git$/iu.test(repository)) return null;
  return CONTEXT_TREE_REPOSITORY_PATTERN.test(repository) ? repository : null;
}

/**
 * Canonical branch for the external CLI's `connect --ref`, or null when the value
 * is not a usable branch name. Accepts `refs/heads/<branch>` and strips it, and
 * otherwise mirrors the subset of `git check-ref-format --branch` a config typo
 * can realistically hit.
 */
export function normalizeContextTreeRef(value: string): string | null {
  const ref = value.trim().replace(/^refs\/heads\//u, "");
  if (ref.length === 0 || ref.length > 255 || hasWhitespaceOrControl(ref)) return null;
  if (/[~^:?*[\\]|\.\.|@\{|\/\/|\.lock$|\/$|^[-/.]|\/\./u.test(ref) || ref === "@") return null;
  return ref;
}

export const clientConfigSchema = defineConfig({
  server: {
    url: field(z.string(), {
      env: "FIRST_TREE_SERVER_URL",
      prompt: { message: "Server URL:", default: "http://localhost:8000" },
    }),
  },
  client: {
    // Stable per-machine client identifier. Auto-generated on first start and
    // written back to client.yaml so the SDK keeps the same id across
    // restarts — agents pin to `clients.id` on the server, so a fresh random
    // id every run would orphan every pinned agent (Rule R-RUN WRONG_CLIENT).
    id: field(z.string().regex(/^client_[a-f0-9]{8}$/), {
      auto: "client-id",
      env: "FIRST_TREE_CLIENT_ID",
    }),
  },
  update: {
    policy: field(updatePolicySchema.default(UPDATE_POLICY_DEFAULT), {
      env: "FIRST_TREE_UPDATE_POLICY",
    }),
    restart_quiet_seconds: field(z.number().int().min(1).max(3600).default(30), {
      env: "FIRST_TREE_UPDATE_RESTART_QUIET_SECONDS",
    }),
    restart_check_interval_seconds: field(z.number().int().min(5).max(300).default(10), {
      env: "FIRST_TREE_UPDATE_RESTART_CHECK_INTERVAL_SECONDS",
    }),
    prompt_timeout_seconds: field(z.number().int().min(10).max(600).default(60), {
      env: "FIRST_TREE_UPDATE_PROMPT_TIMEOUT_SECONDS",
    }),
  },
  context_tree: {
    // GitHub OWNER/REPO of the Context Tree every Agent on this machine uses
    // through the `@first-tree-ai/context-tree` CLI, overriding each Agent's Team
    // Context Tree binding. Unset means each Agent uses its Team binding (when it
    // is a GitHub repository) or runs without a tree.
    repository: field(
      z
        .string()
        .transform((value, context) => {
          const repository = normalizeContextTreeRepository(value);
          if (repository !== null) return repository;
          context.addIssue({
            code: "custom",
            message: "Context Tree repository must be a GitHub identity such as acme/context.",
          });
          return z.NEVER;
        })
        .optional(),
      { env: "FIRST_TREE_CONTEXT_TREE_REPOSITORY" },
    ),
    // Branch of `repository` to read and publish. Unset means the repository's
    // default branch, looked up when a workspace is connected.
    ref: field(
      z
        .string()
        .transform((value, context) => {
          const ref = normalizeContextTreeRef(value);
          if (ref !== null) return ref;
          context.addIssue({ code: "custom", message: "Context Tree ref must be a Git branch name such as main." });
          return z.NEVER;
        })
        .optional(),
      { env: "FIRST_TREE_CONTEXT_TREE_REF" },
    ),
  },
  logLevel: field(logLevelSchema.default("info"), { env: "FIRST_TREE_LOG_LEVEL" }),
});

export type ClientConfig = InferConfig<typeof clientConfigSchema>;

/** Typed accessor for client configuration singleton. */
export function getClientConfig(): ClientConfig {
  return getConfig<ClientConfig>();
}

/**
 * The GitHub OWNER/REPO configured for external Context Tree mode, or `null`.
 *
 * Read straight off `client.yaml` rather than through {@link getClientConfig},
 * because the callers that need it — the CLI's `login` path and the standalone
 * `AgentRuntime` boot path — do not always initialize the config singleton.
 *
 * Never throws: an unreadable or malformed config means "no machine-wide tree",
 * which is a healthy state, so resolution falls through to the Team binding
 * rather than failing a login or a session start.
 *
 * The pattern is re-checked here rather than left to the field schema because
 * `resolveConfigReadonly` returns file values unvalidated. Without this check a
 * repository the CLI rejects would still override every Agent's Team binding.
 */
export function readContextTreeRepository(): string | null {
  return readContextTreeRepositorySetting().repository;
}

/** Raw and canonical repository settings, preserving set-but-unusable values for diagnostics. */
export function readContextTreeRepositorySetting(): { raw: string | null; repository: string | null } {
  let resolved: Record<string, unknown>;
  try {
    resolved = resolveConfigReadonly({ schema: clientConfigSchema, role: "client" });
  } catch {
    return { raw: null, repository: null };
  }
  const group = resolved.context_tree;
  if (typeof group !== "object" || group === null) return { raw: null, repository: null };
  const repository = (group as Record<string, unknown>).repository;
  if (typeof repository !== "string") return { raw: null, repository: null };
  return { raw: repository, repository: normalizeContextTreeRepository(repository) };
}

/**
 * Raw and canonical `context_tree.ref` settings, read like
 * {@link readContextTreeRepositorySetting}: never throws, and keeps a set-but-
 * unusable value for diagnostics. `ref: null` with `raw: null` means "use the
 * repository's default branch".
 */
export function readContextTreeRefSetting(): { raw: string | null; ref: string | null } {
  let resolved: Record<string, unknown>;
  try {
    resolved = resolveConfigReadonly({ schema: clientConfigSchema, role: "client" });
  } catch {
    return { raw: null, ref: null };
  }
  const group = resolved.context_tree;
  if (typeof group !== "object" || group === null) return { raw: null, ref: null };
  const ref = (group as Record<string, unknown>).ref;
  if (typeof ref !== "string") return { raw: null, ref: null };
  return { raw: ref, ref: normalizeContextTreeRef(ref) };
}
