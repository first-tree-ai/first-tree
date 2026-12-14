import type { ContextIntegrationProvider } from "@first-tree/shared";

export type ProviderPluginProbe = {
  provider: ContextIntegrationProvider;
  binaryAvailable: boolean;
  version: string | null;
  compatible: boolean;
  installed: boolean;
  enabled: boolean;
  installedPath: string | null;
  issues: string[];
};

export type ProviderHookTrust = "trusted" | "review_required" | "modified" | "provider_managed" | "unknown";

export type ProviderHookProbe = {
  trust: ProviderHookTrust;
  enabled: boolean | null;
  source: "provider_api" | "provider_managed" | "unavailable";
  issues: string[];
};

export type ProviderHookInspectRequest = {
  marketplaceName: string;
  pluginName: string;
  cwd: string;
  plugin: Pick<ProviderPluginProbe, "installed" | "enabled">;
};

/**
 * Declares which Context Plugin payload files this provider's release actually
 * ships and therefore need materialization and executability verification.
 */
export type ContextPluginPayloadLayout = {
  /** Payload paths materialized in place and required to be executable regular files. */
  readonly executablePaths: readonly string[];
  /** Payload hook files materialized atomically with owner-only permissions. */
  readonly hookPaths: readonly string[];
};

export type ProviderInstallRequest = {
  marketplaceRoot: string;
  marketplaceName: string;
  pluginName: string;
};

export type ProviderCommandResult = {
  stdout: string;
  stderr: string;
};

export type ProviderCommandRunner = (executable: string, args: readonly string[]) => ProviderCommandResult;

export interface ContextIntegrationProviderDriver {
  readonly provider: ContextIntegrationProvider;
  readonly executable: string;
  readonly minimumVersion: string;
  /**
   * Omitted by the standard launcher-plus-hook payload (Claude Code, Codex).
   * Providers whose bundle carries fewer files, such as Pi's skills-only
   * payload, must declare their own layout so the installer never reads
   * files their release does not contain.
   */
  readonly payloadLayout?: ContextPluginPayloadLayout;
  probe(marketplaceName: string, pluginName: string): ProviderPluginProbe;
  inspectHook(request: ProviderHookInspectRequest): Promise<ProviderHookProbe>;
  validateMarketplace(marketplaceRoot: string): void;
  install(request: ProviderInstallRequest): ProviderPluginProbe;
  uninstall(request: Omit<ProviderInstallRequest, "marketplaceRoot">): void;
}

export class ProviderCommandError extends Error {
  constructor(
    readonly executable: string,
    readonly args: readonly string[],
    readonly stderr: string,
    options?: ErrorOptions,
  ) {
    super(`${executable} ${args.join(" ")} failed${stderr.trim() ? `: ${stderr.trim()}` : "."}`, options);
    this.name = "ProviderCommandError";
  }
}

export function parseProviderVersion(output: string): string | null {
  return output.match(/\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/u)?.[1] ?? null;
}

export function pluginIdentity(pluginName: string, marketplaceName: string): string {
  return `${pluginName}@${marketplaceName}`;
}
