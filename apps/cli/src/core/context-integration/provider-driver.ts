import type { ContextIntegrationProvider } from "@first-tree/shared";

export type ProviderPluginProbe = {
  provider: ContextIntegrationProvider;
  binaryAvailable: boolean;
  version: string | null;
  compatible: boolean;
  installed: boolean;
  enabled: boolean;
  installedPath: string | null;
  payloadContext?: ProviderPayloadContext | null;
  issues: string[];
};

/**
 * Where this provider keeps First Tree's installed payload and how to verify
 * it. `payloadRoot` is the provider-owned directory the install projected;
 * `handoffRoot` is the parent directory containing the projected `skills/` for
 * the current-session handoff; `ownedFiles` lists exactly the files First Tree
 * owns inside `payloadRoot` (providers such as deepseek-harness share
 * that root with user-owned Skills, so the whole tree must never be hashed
 * or replaced).
 */
export type ProviderPayloadContext = {
  payloadRoot: string;
  handoffRoot: string;
  ownedFiles: readonly string[];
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
  readonly payloadLayout?: ContextPluginPayloadLayout;
  probe(marketplaceName: string, pluginName: string): ProviderPluginProbe;
  resolvePayloadContext?(pluginName: string): ProviderPayloadContext | null;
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

export function resolveInstalledPayloadContext(
  probe: ProviderPluginProbe,
  driver: ContextIntegrationProviderDriver,
  pluginName: string,
): ProviderPayloadContext | null {
  return probe.payloadContext ?? driver.resolvePayloadContext?.(pluginName) ?? null;
}
