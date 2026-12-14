import type { ContextPluginPayloadLayout } from "../provider-driver.js";

/**
 * Pi's bundle is skills-only: no launcher and no hooks.json, so there is
 * nothing to materialize beyond the Skills' invocation substitution.
 */
export const piContextPluginPayloadLayout = {
  executablePaths: [],
  hookPaths: [],
} as const satisfies ContextPluginPayloadLayout;
