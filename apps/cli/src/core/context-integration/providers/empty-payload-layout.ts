import type { ContextPluginPayloadLayout } from "../provider-driver.js";

export const emptyContextPluginPayloadLayout = {
  executablePaths: [],
  hookPaths: [],
} as const satisfies ContextPluginPayloadLayout;
