import type { ContextIntegrationProvider } from "@first-tree/shared";
import type { ContextIntegrationProviderDriver } from "./provider-driver.js";
import { ClaudeCodeContextIntegrationDriver } from "./providers/claude-code.js";
import { CodexContextIntegrationDriver } from "./providers/codex.js";
import { OpenCodeContextIntegrationDriver } from "./providers/opencode.js";
import { PiContextIntegrationDriver } from "./providers/pi.js";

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
    case "pi":
      return new PiContextIntegrationDriver();
  }
}
