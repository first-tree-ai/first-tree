import type { ContextIntegrationProvider } from "@first-tree/shared";
import type { ContextIntegrationProviderDriver } from "./provider-driver.js";
import { ClaudeCodeContextIntegrationDriver } from "./providers/claude-code.js";
import { CodexContextIntegrationDriver } from "./providers/codex.js";
import { DshContextIntegrationDriver } from "./providers/deepseek-harness.js";
import { OpenCodeContextIntegrationDriver } from "./providers/opencode.js";

export function createContextIntegrationProviderDriver(
  provider: ContextIntegrationProvider,
): ContextIntegrationProviderDriver {
  switch (provider) {
    case "claude-code":
      return new ClaudeCodeContextIntegrationDriver();
    case "codex":
      return new CodexContextIntegrationDriver();
    case "opencode":
      return new OpenCodeContextIntegrationDriver();
    case "deepseek-harness":
      return new DshContextIntegrationDriver();
  }
}
